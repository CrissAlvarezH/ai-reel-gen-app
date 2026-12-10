// The motor's jobs (the cloud's docs/web-y-motor.md §6): what the web may ask his computer to do, as a closed list with
// the parameters each one takes. The account checks a job before queueing it and the motor checks it again before
// running it (server/motor-jobs.ts), with these same rules (the cloud copies shared/docs/ as it is). There is no job
// that runs a command or a free prompt: an automation's prompts are his, synced as a document.
import {MAX_ACCOUNT_REELS, MAX_ANALYSIS_SECONDS, RESEARCH_MAX_ANALYSE} from '../types.ts';
import {CODE as REEL_CODE, USER as IG_USER} from './inspiration.ts';
import {ID as RESEARCH_ID, KEY as RESEARCH_KEY} from './research.ts';
import {SLIDE_ID, SLUG} from './audit.ts';
import {CHAT_ID, GENERAL} from './chats.ts';
import {bad} from './errors.ts';

const ID = /^[0-9a-f]{8}$/; // an automation's or a run's id (newId)
const REPORT_ID = /^[0-9a-f]{10}$/; // an audit report's (fact-audit.ts)
const SUGGEST = ['levels', 'pillars', 'problems', 'wants'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !ID.test(v)) throw bad(`${what} no es válida`);
  return v;
};
const limit = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ACCOUNT_REELS) throw bad(`de 1 a ${MAX_ACCOUNT_REELS} reels`);
  return n;
};

const research = (v: unknown) => {
  if (typeof v !== 'string' || !RESEARCH_ID.test(v)) throw bad('la investigación no es válida');
  return v;
};
const onResearch = (p: Record<string, unknown>) => ({research: research(p.research)});
// "Analizar": the best n not analysed yet, or those videos.
function analyse(p: Record<string, unknown>) {
  if (Array.isArray(p.keys)) {
    const keys = [...new Set(p.keys)];
    if (!keys.length || keys.length > RESEARCH_MAX_ANALYSE || !keys.every((k) => typeof k === 'string' && RESEARCH_KEY.test(k))) throw bad(`de 1 a ${RESEARCH_MAX_ANALYSE} videos de la investigación`);
    return {research: research(p.research), keys};
  }
  const top = Number(p.top ?? 5);
  if (!Number.isInteger(top) || top < 1 || top > RESEARCH_MAX_ANALYSE) throw bad(`de 1 a ${RESEARCH_MAX_ANALYSE} videos`);
  return {research: research(p.research), top};
}

const igUser = (v: unknown) => {
  if (typeof v !== 'string' || !IG_USER.test(v)) throw bad('la cuenta no es válida');
  return v;
};
const reelCode = (v: unknown) => {
  if (typeof v !== 'string' || !REEL_CODE.test(v)) throw bad('el reel no es válido');
  return v;
};
const onReel = (p: Record<string, unknown>) => ({account: igUser(p.account), code: reelCode(p.code)});
// "Analizar…" of an account, "Procesar" of loose videos, Destacados' "Analizar" (codes): as the app's processAccount takes them.
function processParams(p: Record<string, unknown>) {
  const out: Record<string, unknown> = {account: igUser(p.account), reanalyse: p.reanalyse === true};
  if (p.codes != null) {
    if (!Array.isArray(p.codes) || !p.codes.length || p.codes.length > MAX_ACCOUNT_REELS) throw bad('reels que no son de esta cuenta');
    return {...out, codes: [...new Set(p.codes.map(reelCode))]};
  }
  if (p.limit == null) return out;
  const maxSeconds = Number(p.maxSeconds);
  if (!Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > MAX_ANALYSIS_SECONDS) throw bad(`la duración máxima para analizar es de 1 a ${MAX_ANALYSIS_SECONDS} segundos`);
  return {...out, limit: limit(p.limit), maxSeconds, fetch: p.fetch === true};
}

const slug = (v: unknown) => {
  if (typeof v !== 'string' || !SLUG.test(v)) throw bad('ese video no existe');
  return v;
};
const slideId = (v: unknown) => {
  if (typeof v !== 'string' || !SLIDE_ID.test(v)) throw bad('esa lámina no está en el carrusel');
  return v;
};
// A short string; empty only where it means "the default".
const str = (v: unknown, max: number, error: string, empty = false) => {
  if (typeof v !== 'string' || v.length > max || (!empty && !v)) throw bad(error);
  return v;
};

// A message to the agent from the web (the cloud's docs/motor-central.md §10, chat): its turn runs on the motor, in
// the conversation chat of key (a video's, or the general one). What goes with it, as the app's chat sends it: where he
// is in the UI (context: its plain fields only), the reels and ideas attached and the reviews of the video. create: it
// starts a new video or carousel (Nuevo reel), which the motor makes before the turn, as the app does. model/effort:
// his choice in its message box, within his plan (the motor checks again). The text is his: the account runs it
// through its guardrails before queueing it.
export const MAX_CHAT_TEXT = 20_000;
const AUDITS = ['audience', 'hook', 'facts'];
const plain = (v: unknown) => {
  if (!isObj(v)) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, x] of Object.entries(v).slice(0, 30)) {
    if (!/^[a-zA-Z]{1,30}$/.test(k)) continue;
    if (typeof x === 'string') out[k] = x.slice(0, 200);
    else if ((typeof x === 'number' && Number.isFinite(x)) || typeof x === 'boolean') out[k] = x;
  }
  return out;
};
const objects = (v: unknown, max: number, keys: string[]) =>
  (Array.isArray(v) ? v : []).slice(0, max).flatMap((x) => {
    if (!isObj(x)) return [];
    const o: Record<string, string | boolean> = {};
    for (const k of keys) if (typeof x[k] === 'string') o[k] = (x[k] as string).slice(0, 300);
    if (x.own === true) o.own = true;
    return [o];
  });
function chatTurn(p: Record<string, unknown>) {
  const key = p.key === GENERAL ? GENERAL : slug(p.key);
  if (typeof p.chat !== 'string' || !CHAT_ID.test(p.chat)) throw bad('conversación no encontrada', 404);
  if (p.text != null && typeof p.text !== 'string') throw bad('el mensaje no es válido');
  const text = ((p.text as string | undefined) ?? '').trim();
  if (text.length > MAX_CHAT_TEXT) throw bad(`el mensaje es demasiado largo (máximo ${MAX_CHAT_TEXT} caracteres)`);
  const out: Record<string, unknown> = {key, chat: p.chat, text};
  if (p.model != null && p.model !== '') out.model = str(p.model, 80, 'ese modelo no es válido');
  if (p.effort != null && p.effort !== '') out.effort = str(p.effort, 20, 'ese esfuerzo no es válido');
  const context = plain(p.context);
  if (context) out.context = context;
  const refs = key === GENERAL ? objects(p.refs, 20, ['account', 'code', 'label']) : [];
  const ideas = key === GENERAL ? objects(p.ideas, 20, ['id', 'title']) : [];
  const audit = key === GENERAL || !Array.isArray(p.audit) ? [] : [...new Set(p.audit.filter((k): k is string => AUDITS.includes(k as string)))];
  if (refs.length) out.refs = refs;
  if (ideas.length) out.ideas = ideas;
  if (audit.length) out.audit = audit;
  if (p.create != null) {
    if (key !== GENERAL || !isObj(p.create)) throw bad('un video nuevo empieza en la conversación general');
    const c = p.create;
    if (c.kind !== 'video' && c.kind !== 'carousel') throw bad('eso no se puede crear');
    if (!text) throw bad(`escribe de qué va el ${c.kind === 'carousel' ? 'carrusel' : 'video'}`);
    out.create = {
      kind: c.kind,
      ...(c.style != null && c.style !== '' ? {style: str(c.style, 80, 'el estilo no es válido')} : {}),
      ...(c.kind === 'video' && c.format != null && c.format !== '' ? {format: str(c.format, 80, 'el formato no es válido')} : {}),
      ...(c.kind === 'carousel' && c.from != null && c.from !== '' ? {from: slug(c.from)} : {}),
      ...(typeof c.brief === 'string' && c.brief.trim() ? {brief: c.brief.trim().slice(0, 4000)} : {}),
    };
  }
  if (!text && !refs.length && !ideas.length && !audit.length) throw bad('mensaje vacío');
  return out;
}

// What a job spends on the motor (the cloud's docs/motor-central.md §4): render, CPU and long; agent, a turn of Claude;
// light, downloads, estimates and edits. The central motor has a number of slots for each, and the account hands it
// jobs of a class only while it has one free, with each user's own cap of their plan.
export const JOB_CLASSES = ['render', 'agent', 'light'] as const;
export type JobClass = (typeof JOB_CLASSES)[number];

type Spec = {
  params: (raw: Record<string, unknown>) => Record<string, unknown>;
  class?: JobClass; // light when missing
  // ask: the web waits for its answer (a question only his computer can answer, such as what a download would cost);
  // otherwise it's queued and the page follows it.
  ask?: boolean;
};

export const JOBS = {
  // trigger cron: the account queued it at its time (the central motor's schedules, the cloud's
  // services/automation-schedule.ts); otherwise someone pressed "Ejecutar ahora".
  'automation.run': {class: 'agent', params: (p) => ({automation: id(p.automation, 'la automatización'), ...(p.trigger === 'cron' ? {trigger: 'cron'} : {})})},
  'automation.stop': {params: (p) => ({run: id(p.run, 'la ejecución')})},
  'account.estimate': {ask: true, params: (p) => ({limit: limit(p.limit)})},
  'account.refreshCost': {ask: true, params: () => ({})},
  // Mi cuenta: downloading its newest reels and reading one's numbers again (charged, after the page showed what it
  // would cost); "Analizar" (those reels, or all not analysed yet) with his agent, and stopping it.
  'account.fetch': {params: (p) => ({limit: limit(p.limit)})},
  'account.refresh': {params: (p) => ({code: reelCode(p.code)})},
  'account.analyse': {
    class: 'agent',
    params: (p) => {
      if (p.all === true) return {all: true};
      if (!Array.isArray(p.codes) || !p.codes.length || p.codes.length > MAX_ACCOUNT_REELS) throw bad('elige los reels que quieres analizar');
      return {codes: [...new Set(p.codes.map(reelCode))]};
    },
  },
  'account.stop': {params: () => ({})},
  'inspiration.estimate': {
    ask: true,
    params: (p) => {
      const input = typeof p.input === 'string' ? p.input.slice(0, 5000) : '';
      const kind = p.kind === 'account' || p.kind === 'video' ? p.kind : undefined;
      return {input, limit: limit(p.limit ?? 30), ...(kind ? {kind} : {})};
    },
  },
  // Inspiración: downloading (charged) only after the page showed what it would cost; processing and analysing (his
  // agent's subscription) in the background, which his computer reports until it's done.
  'inspiration.add': {
    params: (p) => {
      const input = typeof p.input === 'string' ? p.input.slice(0, 5000) : '';
      const n = Number(p.limit ?? 30);
      if (!Number.isInteger(n) || n < 1 || n > 500) throw bad('de 1 a 500 reels');
      const kind = p.kind === 'account' || p.kind === 'video' ? p.kind : undefined;
      return {input, limit: n, ...(kind ? {kind} : {}), refresh: p.refresh === true};
    },
  },
  'inspiration.process': {class: 'agent', params: processParams},
  'inspiration.analyse': {class: 'agent', params: onReel},
  'inspiration.refresh': {params: onReel},
  'inspiration.stop': {params: (p) => ({account: igUser(p.account)})},
  // Perfil de audiencia: the agent's suggestions (levels, pillars, problems, wants), as the page asks for them. It
  // answers within minutes: the web waits for it.
  'audience.suggest': {
    class: 'agent',
    ask: true,
    params: (p) => {
      if (!SUGGEST.includes(p.kind as string)) throw bad('esa sugerencia no existe');
      const out: Record<string, unknown> = {kind: p.kind};
      const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, 300)) : []);
      if (p.kind === 'problems') out.pillars = strings(p.pillars, 30);
      if (p.kind === 'wants') {
        out.only = strings(p.only, 100);
        out.wants = (Array.isArray(p.wants) ? p.wants : []).slice(0, 100).map((w) => (isObj(w) ? {want: String(w.want ?? '').slice(0, 300), so1: String(w.so1 ?? '').slice(0, 300), so2: String(w.so2 ?? '').slice(0, 300)} : {}));
      }
      return out;
    },
  },
  // Auditoría: the chosen videos, each a new report (his agent's subscription), and stopping one. auto: the automatic
  // audit of the scripts that changed, which the account queues for the central motor (as his computer's scanner does).
  'audit.run': {
    class: 'agent',
    params: (p) => {
      if (!Array.isArray(p.slugs) || !p.slugs.length || p.slugs.length > 200 || !p.slugs.every((x) => typeof x === 'string' && SLUG.test(x))) throw bad('elige al menos un video');
      return {slugs: [...new Set(p.slugs as string[])], ...(p.auto === true ? {auto: true} : {})};
    },
  },
  'audit.stop': {
    params: (p) => {
      if (typeof p.report !== 'string' || !REPORT_ID.test(p.report)) throw bad('el reporte no es válido');
      return {report: p.report};
    },
  },
  // Biblioteca: deleting a video or carousel for good (the page asked for the word typed out). The web waits for it.
  'reel.remove': {
    ask: true,
    params: (p) => {
      if (typeof p.slug !== 'string' || !SLUG.test(p.slug)) throw bad('ese video no existe');
      return {slug: p.slug};
    },
  },
  // A video's or carousel's page: its style and voice, a carousel's slides and rendering it, the two reviews of a
  // script and the agent's structure tags for one. The edits answer at once (the web waits); a review, minutes.
  'reel.style': {ask: true, params: (p) => ({slug: slug(p.slug), style: str(p.style, 80, 'el estilo no es válido')})},
  'reel.voice': {
    ask: true,
    params: (p) => (p.voiceId == null || p.voiceId === '' ? {slug: slug(p.slug)} : {slug: slug(p.slug), voiceId: str(p.voiceId, 80, 'la voz no es válida'), voiceName: typeof p.voiceName === 'string' ? p.voiceName.slice(0, 120) : ''}),
  },
  'carousel.edit': {
    ask: true,
    params: (p) => {
      const out = {slug: slug(p.slug)};
      if (p.op === 'order') {
        if (!Array.isArray(p.order) || !p.order.length || p.order.length > 50 || !p.order.every((x) => typeof x === 'string' && SLIDE_ID.test(x))) throw bad('el orden tiene que nombrar cada lámina una vez');
        return {...out, op: 'order', order: p.order};
      }
      if (p.op === 'remove') return {...out, op: 'remove', id: slideId(p.id)};
      if (p.op !== 'add') throw bad('ese cambio no existe');
      return {...out, op: 'add', ...(p.after != null ? {after: slideId(p.after)} : {}), ...(p.duplicate != null ? {duplicate: slideId(p.duplicate)} : {}), ...(typeof p.title === 'string' ? {title: p.title.slice(0, 200)} : {})};
    },
  },
  'carousel.render': {class: 'render', params: (p) => ({slug: slug(p.slug), ...(typeof p.note === 'string' ? {note: p.note.slice(0, 200)} : {})})},
  'check.run': {
    class: 'agent',
    ask: true,
    params: (p) => {
      if (p.check !== 'audience' && p.check !== 'hook') throw bad('esa revisión no existe');
      return {slug: slug(p.slug), check: p.check, force: p.force === true};
    },
  },
  'check.model': {
    ask: true,
    params: (p) => {
      if (p.check !== 'audience' && p.check !== 'hook') throw bad('esa revisión no existe');
      return {check: p.check, model: str(p.model, 80, 'ese modelo no es válido', true)};
    },
  },
  'beats.suggest': {
    class: 'agent',
    ask: true,
    params: (p) => {
      if (typeof p.text !== 'string' || !p.text.trim()) throw bad('el guion está vacío');
      if (p.text.length > 20_000) throw bad('el guion es demasiado largo');
      return {slug: slug(p.slug), text: p.text};
    },
  },
  // Investigación: what costs (searching) is asked for only after the page showed what it would cost (the estimate).
  // The rest runs in the background on his computer, which reports how it goes until it ends.
  'research.estimate': {ask: true, params: onResearch},
  'research.propose': {class: 'agent', params: onResearch},
  'research.search': {params: onResearch},
  'research.analyse': {class: 'agent', params: analyse},
  'research.report': {class: 'agent', params: onResearch},
  'research.stop': {params: onResearch},
  // The chat on the web: a turn of the agent (it lasts as long as the turn; the page follows its reports).
  'chat.turn': {class: 'agent', params: chatTurn},
} satisfies Record<string, Spec>;

export type JobType = keyof typeof JOBS;
export const isJobType = (t: unknown): t is JobType => typeof t === 'string' && Object.hasOwn(JOBS, t);
export const jobClass = (type: string): JobClass => (isJobType(type) ? ((JOBS[type] as Spec).class ?? 'light') : 'light');

// A job as both sides accept it: a known type and its parameters cleaned.
export function cleanJob(type: unknown, params: unknown): {type: JobType; params: Record<string, unknown>; ask: boolean} {
  if (!isJobType(type)) throw bad('ese trabajo no existe');
  const spec: Spec = JOBS[type];
  return {type, params: spec.params(isObj(params) ? params : {}), ask: !!spec.ask};
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled';
// What the motor gets when it claims one. projectId: the account's id of the project it runs in; rev: that project's
// revision then, which the motor brings first if it's behind (the job may be about something just made on the web).
// ownerId: whose project it is, only to the central motor (it keeps each user's projects in their own folder).
export type ClaimedJob = {id: string; projectId: string; type: JobType; params: Record<string, unknown>; rev?: number; ownerId?: number};

// The device id of the central motor (the cloud's docs/motor-central.md): the one motor that serves every project made
// on the web, whatever its owner. It logs in with a motor credential, never as a user, and no user's computer may use it.
export const CENTRAL_DEVICE = 'motor-central';
