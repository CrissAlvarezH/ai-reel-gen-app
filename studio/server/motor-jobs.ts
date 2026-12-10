// The motor's jobs (the cloud's docs/web-y-motor.md §6): what the web asks this computer to do. It takes them from the
// account one at a time as they come (claim waits there while there's nothing), checks each again with the same
// rules the account used (shared/docs/jobs.ts), runs it in the project of this computer linked to that one of the
// account, and says how it ended. A job of a project that isn't here, of an unknown type or with bad parameters fails
// with the reason; nothing outside that closed list can be asked for.
import fs from 'node:fs';
import path from 'node:path';
import * as account from './account.ts';
import * as automations from './automations.ts';
import * as cloud from './cloud.ts';
import * as insp from './inspiration.ts';
import * as research from './research.ts';
import * as syncQueue from './sync-queue.ts';
import {ROOT, projectDir, withProject} from './workspace.ts';
import {cleanJob, type ClaimedJob, type JobType} from '../shared/docs/jobs.ts';

type Handler = (project: string, params: Record<string, unknown>, job: ClaimedJob) => unknown;

// What a job is about, that may have just been made on the web: once it's here, the job needn't wait for the whole sync.
const researchHere = (project: string, p: Record<string, unknown>) => fs.existsSync(path.join(projectDir(project), 'research', p.research as string, 'research.json'));
const NEEDS: Partial<Record<JobType, (project: string, p: Record<string, unknown>) => boolean>> = {
  'automation.run': (project, p) => automations.has(project, p.automation as string),
  'research.estimate': researchHere,
  'research.propose': researchHere,
};

export const timing = {idle: 10_000, retry: 15_000, progress: 3000, catchUp: 90_000, askCatchUp: 15_000};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms).unref());

// Something that goes on in the background here (a research searching, analysing…): the job lasts as long as it does.
// Meanwhile it says how it goes (which also keeps the job its own: its lease) and stops it if the web asked to; at the
// end, the error it saved, if any, is the job's.
export async function follow(job: ClaimedJob, w: ReturnType<typeof research.working>, stop: () => void) {
  if (!w) return {ok: true};
  let ended = false;
  const done = w.done.finally(() => void (ended = true));
  while (!ended) {
    const j = w.job();
    const text = `${j.stage}${j.total ? ` ${j.done}/${j.total}` : ''}${j.note ? `: ${j.note}` : ''}`.slice(0, 300);
    const {cancel} = await cloud.motorApi.progress(job.id, {text, ...(j.total ? {pct: Math.min(100, Math.round((100 * j.done) / j.total))} : {}), data: {job: j, busy: w.busy()}}).catch(() => ({cancel: false}));
    if (cancel) stop();
    await Promise.race([done, new Promise((r) => setTimeout(r, timing.progress))]); // not unref'd: a job is going on
  }
  const error = await done;
  if (error) throw Object.assign(new Error(error), {status: 400});
  return {ok: true};
}
const researching = (start: (project: string, id: string, p: Record<string, unknown>) => unknown) => async (project: string, p: Record<string, unknown>, job: ClaimedJob) => {
  const id = p.research as string;
  await start(project, id, p);
  return follow(job, research.working(project, id), () => research.stop(project, id));
};

const HANDLERS: Record<JobType, Handler> = {
  'automation.run': (project, p) => ({run: automations.runIn(project, p.automation as string)}),
  'automation.stop': (_project, p) => (automations.stop(p.run as string), {ok: true}),
  // What a download would cost: read in that project (its scraper, the reels it has) before their first await.
  'account.estimate': (project, p) => withProject(project, () => account.estimate(p.limit)),
  'account.refreshCost': (project) => withProject(project, () => account.refreshCost()),
  'inspiration.estimate': (project, p) => withProject(project, () => insp.estimate(p.input, p.limit as number, p.kind as insp.AddKind)),
  'research.estimate': (project, p) => research.estimate(project, p.research as string),
  'research.propose': researching(research.propose),
  'research.search': researching(research.search),
  'research.analyse': researching((project, id, p) => research.analyse(project, id, p.keys ? {keys: p.keys} : {top: p.top})),
  'research.report': researching(research.report),
  'research.stop': (project, p) => (research.stop(project, p.research as string), {ok: true}),
};

export async function runJob(job: ClaimedJob) {
  let status: 'done' | 'error' = 'done';
  let result: unknown = null;
  try {
    const {type, params, ask} = cleanJob(job.type, job.params);
    const project = cloud.localProjectOf(job.projectId);
    if (!project) throw Object.assign(new Error('ese proyecto no está en este equipo: sincronízalo en él primero'), {status: 404});
    // What the web just made (a research, an automation's change) has to be here first. If it can't come, the job
    // runs on what this computer has.
    if (job.rev && !(await syncQueue.catchUp(project, job.rev, ask ? timing.askCatchUp : timing.catchUp, () => !!NEEDS[type]?.(project, params)))) console.warn(`[trabajo] ${job.type}: el proyecto no se puso al día con la cuenta a tiempo`);
    result = (await HANDLERS[type](project, params, job)) ?? null;
  } catch (e) {
    status = 'error';
    const err = e as Error & {status?: number};
    result = {error: err.message, status: err.status && err.status < 500 ? err.status : 500};
    if (!err.status || err.status >= 500) console.error(`[trabajo] ${job.type}:`, e);
  }
  await cloud.motorApi.finish(job.id, status, result).catch((e) => console.warn(`[trabajo] no pude avisar cómo terminó ${job.type}:`, (e as Error).message));
}

// The loop, while the studio runs. Signed out or with no workspace it waits; an account server without jobs stops it.
let started = false;
export function startJobs() {
  if (started) return;
  started = true;
  void (async () => {
    for (;;) {
      if (!ROOT || !cloud.signedIn()) {
        await sleep(timing.idle);
        continue;
      }
      try {
        const {job} = await cloud.motorApi.claim();
        if (job) void runJob(job); // the next one can come while this one runs
      } catch (e) {
        if ((e as {oldServer?: boolean}).oldServer) return;
        await sleep(timing.retry);
      }
    }
  })();
}
