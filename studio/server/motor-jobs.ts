// The motor's jobs (the cloud's docs/web-y-motor.md §6): what the web asks this computer to do. It takes them from the
// account one at a time as they come (claim waits there while there's nothing), checks each again with the same
// rules the account used (shared/docs/jobs.ts), runs it in the project of this computer linked to that one of the
// account, and says how it ended. A job of a project that isn't here, of an unknown type or with bad parameters fails
// with the reason; nothing outside that closed list can be asked for.
//
// The central motor (CENTRAL, the cloud's docs/motor-central.md §3) takes every user's jobs: a project that isn't on its
// disk comes from the account first (in its owner's folder), each job gets its owner's keys for itself alone
// (isolation.ts runIsolated; with REEL_STUDIO_ISOLATION=docker, what runs the agent's or the user's code goes in a
// container of its own: spawnIsolated), and a project with no job in KEEP_DAYS leaves
// the disk (sweepIdle): the account has all of it. It runs several at once, up to its slots of each class (SLOTS, §4),
// telling the account which are free when it claims; each job runs on the Claude credential its owner's plan allows
// (§5), and when it ends the motor reports what it used (§6).
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as account from './account.ts';
import * as audience from './audience.ts';
import * as automations from './automations.ts';
import * as factAudit from './fact-audit.ts';
import * as cloud from './cloud.ts';
import * as insp from './inspiration.ts';
import * as research from './research.ts';
import * as library from './library-report.ts';
import {removeReel} from './remove-reel.ts';
import * as edits from './reel-edits.ts';
import * as beats from './beats.ts';
import * as carousel from './carousel.ts';
import * as scriptCheck from './script-check.ts';
import * as hookCheck from './hook-check.ts';
import {chatTurn} from './chat-job.ts';
import {listSlugs} from './reels.ts';
import * as syncQueue from './sync-queue.ts';
import {currentJob, isolating, meter, prepareRunner, runIsolated, setUsageFile, settled, type JobScope, type UsageEvent} from './isolation.ts';
import {openFor, openGate} from './gate.ts';
import {CENTRAL, KEEP_DAYS, PROJECT, ROOT, SLOTS, evictProject, listProjects, ownerOf, projectDir, withProject} from './workspace.ts';
import {JOB_CLASSES, cleanJob, jobClass, type ClaimedJob, type JobClass, type JobType} from '../shared/docs/jobs.ts';

type Handler = (project: string, params: Record<string, unknown>, job: ClaimedJob) => unknown;

// What a job is about, that may have just been made on the web: once it's here, the job needn't wait for the whole sync.
const researchHere = (project: string, p: Record<string, unknown>) => fs.existsSync(path.join(projectDir(project), 'research', p.research as string, 'research.json'));
const NEEDS: Partial<Record<JobType, (project: string, p: Record<string, unknown>) => boolean>> = {
  // A video's conversation needs the video.
  'chat.turn': (project, p) => p.key === '_general' || fs.existsSync(path.join(projectDir(project), 'videos', p.key as string)),
  'automation.run': (project, p) => automations.has(project, p.automation as string),
  'research.estimate': researchHere,
  'research.propose': researchHere,
};

export const timing = {idle: 10_000, retry: 15_000, progress: 3000, catchUp: 90_000, askCatchUp: 15_000};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

// Something that goes on in the background here (a research searching, Inspiración analysing…): the job lasts as long
// as it does. Meanwhile it says how it goes (which also keeps the job its own: its lease) and stops it if the web asked
// to; at the end, the error it saved, if any, is the job's.
export type Following = {report: () => {text: string; pct?: number; data: unknown}; done: Promise<string | null>};
// What each running job last said it was doing (follow), so waiting for what it left going doesn't wipe it.
type Progress = {text: string; pct?: number; data?: unknown};
const reported = new Map<string, Progress>();
export async function follow(job: ClaimedJob, w: Following | null, stop: () => void) {
  if (!w) return {ok: true};
  let ended = false;
  const done = w.done.finally(() => void (ended = true));
  while (!ended) {
    const r = w.report();
    const said = {...r, text: r.text.slice(0, 300)};
    reported.set(job.id, said);
    const {cancel} = await cloud.motorApi.progress(job.id, said).catch(() => ({cancel: false}));
    if (cancel) stop();
    await Promise.race([done, new Promise((r) => setTimeout(r, timing.progress))]); // not unref'd: a job is going on
  }
  const error = await done;
  if (error) throw Object.assign(new Error(error), {status: 400});
  return {ok: true};
}

export function researchFollowing(w: ReturnType<typeof research.working>): Following | null {
  if (!w) return null;
  return {
    report: () => {
      const j = w.job();
      return {text: `${j.stage}${j.total ? ` ${j.done}/${j.total}` : ''}${j.note ? `: ${j.note}` : ''}`, ...(j.total ? {pct: Math.min(100, Math.round((100 * j.done) / j.total))} : {}), data: {job: j, busy: w.busy()}};
    },
    done: w.done,
  };
}
const researching = (start: (project: string, id: string, p: Record<string, unknown>) => unknown) => async (project: string, p: Record<string, unknown>, job: ClaimedJob) => {
  const id = p.research as string;
  await start(project, id, p);
  return follow(job, researchFollowing(research.working(project, id)), () => research.stop(project, id));
};

// Inspiración works on the open project as it goes: a job of another project opens that one first (gate.ts openFor).
// Until Inspiración has nothing going on, reporting what it's doing (each account's job, the reels in process).
const inspirationFollowing = (): Following => ({
  report: () => {
    const a = insp.activity();
    const accounts = Object.keys(a.accounts);
    const reels = Object.keys(a.busy).length;
    return {text: [accounts.length ? accounts.map((u) => `@${u}`).join(', ') : a.loose ? 'reels sueltos' : '', reels ? `${reels} reel${reels === 1 ? '' : 'es'} en proceso` : ''].filter(Boolean).join(' · ') || 'trabajando', data: a};
  },
  done: (async () => {
    while (insp.active()) await new Promise((r) => setTimeout(r, timing.progress));
    return null;
  })(),
});
const stopInspiration = () => {
  const a = insp.activity();
  for (const u of new Set([...Object.keys(a.accounts), ...a.pipelines])) {
    try {
      insp.stopAccount(u);
    } catch {
      /* nothing running there now */
    }
  }
};
const inspiring = (start: (p: Record<string, unknown>) => unknown) => async (project: string, p: Record<string, unknown>, job: ClaimedJob) => {
  openFor(project);
  await start(p);
  return follow(job, inspirationFollowing(), stopInspiration);
};

// Mi cuenta: a download or one reel's numbers again run in the job's project (it needn't be the open one) and last as
// long as the job; "Analizar" works on the open project, like Inspiración, and reports each reel's state until it ends.
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message ?? String(e));
const accountWork = (text: string, data: unknown, work: () => Promise<unknown>) => (job: ClaimedJob) => follow(job, {report: () => ({text, data}), done: errorOf(work())}, () => {});
const accountFollowing = (): Following => ({
  report: () => {
    const a = account.activity();
    return {text: a.analysis ? `analizando ${a.analysis.done}/${a.analysis.total}` : 'analizando', ...(a.analysis?.total ? {pct: Math.round((100 * a.analysis.done) / a.analysis.total)} : {}), data: a};
  },
  done: (async () => {
    while (account.analysing()) await new Promise((r) => setTimeout(r, timing.progress));
    return null;
  })(),
});

// Auditoría: the reports are in its synced document (each reviewer's state as it goes); the job lasts while this
// project has one waiting or running, so the web can tell those that were cut.
const auditing = (project: string): Following => ({
  report: () => ({text: 'auditando', data: null}),
  done: (async () => {
    while (factAudit.runningIn(project)) await new Promise((r) => setTimeout(r, timing.progress));
    return null;
  })(),
});

// An answer that takes minutes (the agent thinking): the job says it's still on it meanwhile, which keeps it its own.
export async function answering<T>(job: ClaimedJob, work: Promise<T>, text: string | (() => Progress) = 'pensando') {
  const beat = setInterval(() => void cloud.motorApi.progress(job.id, typeof text === 'string' ? {text} : text()).catch(() => {}), 30_000);
  try {
    return await work;
  } finally {
    clearInterval(beat);
  }
}
const SUGGEST: Record<string, (p: Record<string, unknown>) => Promise<unknown>> = {
  levels: () => audience.suggestLevels(),
  pillars: () => audience.suggestPillars(),
  problems: (p) => audience.suggestProblems(p.pillars as string[]),
  wants: (p) => audience.suggestWants(p),
};

// A change to one of the project's videos from the web: made in that project, then its page's data goes up at once
// (the web waits for the job, then reads it).
const inVideo = (fn: (slug: string, p: Record<string, unknown>) => unknown) => async (project: string, p: Record<string, unknown>) => {
  const out = withProject(project, () => {
    if (!listSlugs().includes(p.slug as string)) throw Object.assign(new Error('ese video no existe en este equipo'), {status: 404});
    return fn(p.slug as string, p);
  });
  await library.reportNow(project);
  return out ?? {ok: true};
};
// Renderizar un carrusel: the job lasts as long as the render; the page sees it with the carousel's data.
const rendering = (project: string, slug: string, note: unknown): Following => {
  let end!: (error: string | null) => void;
  const done = new Promise<string | null>((r) => (end = r));
  withProject(project, () => edits.renderCarousel(slug, typeof note === 'string' && note ? note : 'desde la web', (r) => end(r.ok ? null : (r.error ?? 'falló el render'))));
  void library.reportNow(project);
  return {report: () => ({text: 'renderizando', data: null}), done: done.finally(() => void library.reportNow(project))};
};
const CHECKS = {audience: scriptCheck, hook: hookCheck};

const HANDLERS: Record<JobType, Handler> = {
  'reel.style': inVideo((slug, p) => edits.changeStyle(slug, p.style)),
  'reel.voice': inVideo((slug, p) => edits.changeVoice(slug, p) ?? {ok: true}),
  'carousel.edit': inVideo((slug, p) => {
    if (!carousel.isCarousel(slug)) throw Object.assign(new Error('ese video no es un carrusel'), {status: 400});
    if (p.op === 'order') return void edits.reorderSlides(slug, p.order);
    if (p.op === 'remove') return void edits.removeSlide(slug, p.id as string);
    return {id: edits.addSlide(slug, p)};
  }),
  'carousel.render': (project, p, job) => {
    if (!withProject(project, () => carousel.isCarousel(p.slug as string))) throw Object.assign(new Error('ese carrusel no existe en este equipo'), {status: 404});
    return follow(job, rendering(project, p.slug as string, p.note), () => {});
  },
  // The review answers when the agent is done; its result is in the video's folder, which goes up right after.
  'check.run': async (project, p, job) => {
    const state = await answering<unknown>(job, CHECKS[p.check as 'audience' | 'hook'].run(p.slug as string, p.force === true, project), 'revisando');
    await library.reportNow(project);
    return state;
  },
  'check.model': async (project, p) => {
    const models = withProject(project, () => scriptCheck.setModel(p.check, p.model));
    await library.reportNow(project);
    return models;
  },
  'beats.suggest': (project, p, job) => answering(job, withProject(project, () => beats.suggest(p.text)), 'etiquetando'),

  // Read in that project (its audience) before the first await.
  'audience.suggest': (project, p, job) => answering(job, withProject(project, () => SUGGEST[p.kind as string](p)), 'sugiriendo'),
  'audit.run': (project, p, job) => {
    withProject(project, () => (p.auto ? factAudit.startAuto(project, p.slugs as string[]) : factAudit.start(p.slugs)));
    return follow(job, auditing(project), () => withProject(project, () => factAudit.stopIn(project)));
  },
  'reel.remove': async (project, p) => {
    withProject(project, () => removeReel(p.slug as string));
    await library.reportNow(project);
    return {ok: true};
  },
  'audit.stop': (project, p) => (withProject(project, () => factAudit.stop(p.report as string)), {ok: true}),
  'account.fetch': (project, p, job) => accountWork('descargando tus reels', {job: {limit: p.limit, started: Date.now()}}, () => account.refreshProject(project, p.limit))(job),
  'account.refresh': (project, p, job) => accountWork('actualizando sus métricas', {refreshing: [p.code]}, () => account.refreshProjectReel(project, p.code as string))(job),
  'account.analyse': async (project, p, job) => {
    openFor(project);
    await account.analyseReels(p);
    return follow(job, accountFollowing(), () => account.analysing() && account.stopAnalysis());
  },
  'account.stop': (project) => {
    if (project !== PROJECT) throw Object.assign(new Error('no se está analizando nada'), {status: 409});
    return (account.stopAnalysis(), {ok: true});
  },
  // On the central motor the job lasts as long as the run: it holds its agent slot, and what its agents use is the job's.
  'automation.run': async (project, p, job) => {
    const run = automations.runIn(project, p.automation as string, p.trigger === 'cron' ? 'cron' : 'manual');
    if (!CENTRAL) return {run};
    const done = (async () => {
      while (automations.runGoing(run)) await new Promise((r) => setTimeout(r, timing.progress));
      return null;
    })();
    await follow(job, {report: () => ({text: 'ejecutando la automatización', data: {run}}), done}, () => automations.runGoing(run) && automations.stop(run));
    return {run};
  },
  'automation.stop': (_project, p) => (automations.stop(p.run as string), {ok: true}),
  // What a download would cost: read in that project (its scraper, the reels it has) before their first await.
  'account.estimate': (project, p) => withProject(project, () => account.estimate(p.limit)),
  'account.refreshCost': (project) => withProject(project, () => account.refreshCost()),
  'inspiration.estimate': (project, p) => withProject(project, () => insp.estimate(p.input, p.limit as number, p.kind as insp.AddKind)),
  'inspiration.add': inspiring((p) => insp.add(p.input, p.limit, p.kind as insp.AddKind, p.refresh === true)),
  'inspiration.process': inspiring((p) => insp.processAccount(p.account as string, p)),
  'inspiration.analyse': inspiring((p) => insp.analyseOne(p.account as string, p.code as string)),
  'inspiration.refresh': async (project, p) => (openFor(project), await insp.refreshReel(p.account as string, p.code as string), {ok: true}),
  'inspiration.stop': (project, p) => {
    if (project !== PROJECT) throw Object.assign(new Error('no tiene nada en marcha'), {status: 409});
    return (insp.stopAccount(p.account as string), {ok: true});
  },
  'research.estimate': (project, p) => research.estimate(project, p.research as string),
  'research.propose': researching(research.propose),
  'research.search': researching(research.search),
  'research.analyse': researching((project, id, p) => research.analyse(project, id, p.keys ? {keys: p.keys} : {top: p.top})),
  'research.report': researching(research.report),
  'research.stop': (project, p) => (research.stop(project, p.research as string), {ok: true}),
  // The web's chat: the job lasts as long as the turn (server/chat-job.ts).
  'chat.turn': (project, p, job) => chatTurn(project, p, job, follow),
};

// The project here that the job is about. The central motor brings it if it isn't here yet, into its owner's folder.
async function projectOf(job: ClaimedJob) {
  const here = cloud.localProjectOf(job.projectId);
  if (!CENTRAL) {
    if (!here) throw Object.assign(new Error('ese proyecto no está en este equipo: sincronízalo en él primero'), {status: 404});
    return here;
  }
  if (!job.ownerId) throw Object.assign(new Error('la cuenta no dijo de quién es el proyecto'), {status: 400});
  const project = here ?? (await syncQueue.bring(job.projectId, job.ownerId));
  if (ownerOf(project) !== job.ownerId) throw Object.assign(new Error('ese proyecto está aquí con otro dueño'), {status: 409});
  return project;
}

// The central motor: when each project last had a job, for sweepIdle (its own file, which never syncs).
const usedFile = (project: string) => path.join(projectDir(project), '.reel-studio', 'motor-used.json');
const running = new Map<string, number>();
function using(project: string, delta: number) {
  running.set(project, (running.get(project) ?? 0) + delta);
  if (!running.get(project)) running.delete(project);
  if (CENTRAL) fs.writeFileSync(usedFile(project), JSON.stringify({at: Date.now()}) + '\n');
}

// Where a tool of the job writes what it used (tools/tts.py, its characters: REEL_STUDIO_USAGE). In the project's own
// folder that never syncs, which a container of the job will have too.
const usagePath = (s: Pick<JobScope, 'job' | 'project'>) => path.join(projectDir(s.project), '.reel-studio', `usage-${s.job.id}.jsonl`);
setUsageFile(usagePath);

const MAX_TOOL_AMOUNT = 10_000_000;
// What the job used, for the account: the totals the motor metered, and what its tools wrote. A key per line that's the
// same if the report is sent again, but not for the same job run again (tag), so each run is charged once.
export function usageOf(s: JobScope, tag: string): (UsageEvent & {key: string})[] {
  const file = usagePath(s);
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n').slice(0, 10_000);
  } catch {
    /* none */
  }
  // With a gate the voice is metered there: the file, which the job's agent could write, doesn't count.
  for (const l of s.token ? [] : lines) {
    try {
      const e = JSON.parse(l) as {kind?: unknown; amount?: unknown; provider?: unknown};
      // Only the voice's characters come this way; the job's tokens, renders and scraping the motor measures itself.
      if (e.kind !== 'tts_chars' || typeof e.amount !== 'number' || !(e.amount >= 0 && e.amount <= MAX_TOOL_AMOUNT)) continue;
      meter({kind: 'tts_chars', amount: Math.round(e.amount), provider: 'elevenlabs', ...(s.keys.ELEVENLABS_API_KEY ? {credential: 'own_key'} : {})}, s);
    } catch {
      /* not a line of it */
    }
  }
  fs.rmSync(file, {force: true});
  const name = (v: string | undefined) => (v || '-').replace(/[^\w.:-]/g, '_').slice(0, 40);
  return [...s.usage.values()]
    .filter((e) => (e.amount ?? 0) + (e.input ?? 0) + (e.output ?? 0) + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0) > 0)
    .map((e) => ({...e, key: `${e.kind}.${name(e.model ?? e.provider)}.${e.credential ?? '-'}.${tag}`.slice(0, 80)}));
}

async function reportUsage(job: ClaimedJob, s: JobScope | null, tag: string) {
  if (!CENTRAL || !s) return;
  const events = usageOf(s, tag);
  for (let i = 0; i < events.length; i += 100) {
    const batch = events.slice(i, i + 100);
    for (let attempt = 1; ; attempt++) {
      try {
        await cloud.motorApi.usage(job.id, batch);
        break;
      } catch (e) {
        if (attempt >= 3) {
          console.warn(`[trabajo] no pude informar el consumo de ${job.type}:`, (e as Error).message);
          break;
        }
        await sleep(2000 * attempt);
      }
    }
  }
}

export async function runJob(job: ClaimedJob) {
  let status: 'done' | 'error' = 'done';
  let result: unknown = null;
  let project = '';
  let scope: JobScope | null = null;
  const tag = randomBytes(3).toString('hex');
  try {
    const {type, params, ask} = cleanJob(job.type, job.params);
    project = await projectOf(job);
    using(project, 1);
    // What the web just made (a research, an automation's change) has to be here first. If it can't come, the job
    // runs on what this computer has.
    if (job.rev && !(await syncQueue.catchUp(project, job.rev, ask ? timing.askCatchUp : timing.catchUp, () => !!NEEDS[type]?.(project, params)))) console.warn(`[trabajo] ${job.type}: el proyecto no se puso al día con la cuenta a tiempo`);
    // Its owner's keys and its Claude credential, for this job alone (never on disk).
    const got = CENTRAL ? await cloud.motorApi.keys(job.id) : {keys: {}};
    if (CENTRAL) fs.mkdirSync(path.dirname(usagePath({job, project})), {recursive: true});
    const here = project;
    // What its agent left going in the background through its gate (a research searching…) is the job's too.
    const work = async () => {
      scope = currentJob();
      const out = await HANDLERS[type](here, params, job);
      if (scope?.holds.size) await answering(job, settled(scope), () => reported.get(job.id) ?? {text: 'terminando lo que dejó en marcha'});
      return out;
    };
    result = (await runIsolated(job, here, got.keys, work, got.credential ?? null)) ?? null;
  } catch (e) {
    status = 'error';
    const err = e as Error & {status?: number};
    result = {error: err.message, status: err.status && err.status < 500 ? err.status : 500};
    if (!err.status || err.status >= 500) console.error(`[trabajo] ${job.type}:`, e);
  }
  if (project) using(project, -1);
  reported.delete(job.id);
  await reportUsage(job, scope, tag);
  await cloud.motorApi.finish(job.id, status, result).catch((e) => console.warn(`[trabajo] no pude avisar cómo terminó ${job.type}:`, (e as Error).message));
}

// The central motor lets go of the projects with no job in KEEP_DAYS, once nothing of theirs is going on (a job, a sync
// with something still to send). Their next job brings them again.
export function sweepIdle(now = Date.now()) {
  if (!CENTRAL) return [];
  const gone: string[] = [];
  for (const {id} of listProjects()) {
    let at = 0;
    try {
      at = JSON.parse(fs.readFileSync(usedFile(id), 'utf8')).at;
    } catch {
      at = fs.statSync(path.join(projectDir(id), 'project.json')).mtimeMs;
    }
    if (now - at < KEEP_DAYS * 86_400_000 || running.has(id) || !syncQueue.idle(id)) continue;
    evictProject(id);
    gone.push(id);
  }
  if (gone.length) syncQueue.refreshWatchers();
  return gone;
}

// The central motor's slots: how many jobs of each class it has running, and how many more it can take.
const busy: Record<JobClass, number> = {render: 0, agent: 0, light: 0};
let freed = () => {};
export const slots = {
  busy,
  free: (): Record<JobClass, number> => Object.fromEntries(JOB_CLASSES.map((c) => [c, Math.max(0, SLOTS[c] - busy[c])])) as Record<JobClass, number>,
  // Runs it in its class's slot until it ends.
  run(job: ClaimedJob) {
    const c = jobClass(job.type);
    busy[c]++;
    return runJob(job).finally(() => {
      busy[c]--;
      freed();
    });
  },
  // Until one of them frees (or a while, so a revoked credential is still noticed).
  wait: () => Promise.race([new Promise<void>((r) => (freed = r)), sleep(timing.idle)]),
};

// The central motor's minute: the account keeps every user's automation schedules and, when one's time comes, queues
// its run as a job like "Ejecutar ahora" (the cloud's services/automation-schedule.ts). Asking each minute is what
// makes a time pass: while this motor is off none does, and one missed is lost, as on his computer (automations.ts).
// It also says which of its projects have scripts due for the automatic audit (fact-audit.ts autoDue).
export async function scheduleTick() {
  const audits = factAudit.autoDue().flatMap((x) => {
    const id = cloud.cloudIdOf(projectDir(x.project));
    return id ? [{projectId: id, due: x.due.slice(0, 200)}] : [];
  });
  return cloud.motorApi.schedule(audits);
}
function startSchedule() {
  const next = () => setTimeout(tick, 60_000 - (Date.now() % 60_000) + 2000).unref(); // just after each minute starts
  const tick = async () => {
    try {
      if (ROOT && cloud.signedIn()) {
        const {queued} = await scheduleTick();
        if (queued) console.log(`[motor] programadas: ${queued} en cola`);
      }
    } catch (e) {
      if ((e as {status?: number}).status !== 401) console.warn('[motor] no pude revisar las programaciones:', (e as Error).message);
    }
    next();
  };
  next();
}

// The loop, while the studio runs. Signed out or with no workspace it waits; an account server without jobs stops it.
// The central motor claims only while it has a free slot, saying which; a user's computer takes each job as it comes.
let started = false;
let refused = false;
export function startJobs() {
  if (started) return;
  started = true;
  if (isolating()) void prepareRunner().then((ok) => ok && CENTRAL && openGate());
  else if (CENTRAL) console.warn('[motor] sin aislamiento (REEL_STUDIO_ISOLATION=none): los agentes y renders de todos corren en este equipo');
  if (CENTRAL) startSchedule();
  if (CENTRAL) setInterval(() => void Promise.resolve().then(() => sweepIdle()).catch((e) => console.warn('[motor] no pude liberar proyectos:', (e as Error).message)), 60 * 60_000).unref();
  void (async () => {
    for (;;) {
      if (!ROOT || !cloud.signedIn()) {
        await sleep(timing.idle);
        continue;
      }
      const free = CENTRAL ? slots.free() : undefined;
      if (free && !Object.values(free).some((n) => n > 0)) {
        await slots.wait();
        continue;
      }
      try {
        const {job} = await cloud.motorApi.claim(free);
        refused = false;
        if (job) void (CENTRAL ? slots.run(job) : runJob(job)); // the next one can come while this one runs
      } catch (e) {
        if ((e as {oldServer?: boolean}).oldServer) return;
        // The central motor's credential was revoked or is wrong: said once, and it keeps trying.
        if (CENTRAL && (e as {status?: number}).status === 401 && !refused) console.warn('[motor]', (e as Error).message);
        refused = (e as {status?: number}).status === 401;
        await sleep(timing.retry);
      }
    }
  })();
}
