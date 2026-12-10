// The motor's jobs (the cloud's docs/web-y-motor.md §6): what the web may ask his computer to do, as a closed list with
// the parameters each one takes. The account checks a job before queueing it and the motor checks it again before
// running it (server/motor-jobs.ts), with these same rules (the cloud copies shared/docs/ as it is). There is no job
// that runs a command or a free prompt: an automation's prompts are his, synced as a document.
import {MAX_ACCOUNT_REELS} from '../types.ts';
import {bad} from './errors.ts';

const ID = /^[0-9a-f]{8}$/; // an automation's or a run's id (newId)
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

type Spec = {
  params: (raw: Record<string, unknown>) => Record<string, unknown>;
  // ask: the web waits for its answer (a question only his computer can answer, such as what a download would cost);
  // otherwise it's queued and the page follows it.
  ask?: boolean;
};

export const JOBS = {
  'automation.run': {params: (p) => ({automation: id(p.automation, 'la automatización')})},
  'automation.stop': {params: (p) => ({run: id(p.run, 'la ejecución')})},
  'account.estimate': {ask: true, params: (p) => ({limit: limit(p.limit)})},
  'account.refreshCost': {ask: true, params: () => ({})},
  'inspiration.estimate': {
    ask: true,
    params: (p) => {
      const input = typeof p.input === 'string' ? p.input.slice(0, 5000) : '';
      const kind = p.kind === 'account' || p.kind === 'video' ? p.kind : undefined;
      return {input, limit: limit(p.limit ?? 30), ...(kind ? {kind} : {})};
    },
  },
} satisfies Record<string, Spec>;

export type JobType = keyof typeof JOBS;
export const isJobType = (t: unknown): t is JobType => typeof t === 'string' && Object.hasOwn(JOBS, t);

// A job as both sides accept it: a known type and its parameters cleaned.
export function cleanJob(type: unknown, params: unknown): {type: JobType; params: Record<string, unknown>; ask: boolean} {
  if (!isJobType(type)) throw bad('ese trabajo no existe');
  const spec: Spec = JOBS[type];
  return {type, params: spec.params(isObj(params) ? params : {}), ask: !!spec.ask};
}

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'canceled';
// What the motor gets when it claims one. projectId: the account's id of the project it runs in.
export type ClaimedJob = {id: string; projectId: string; type: JobType; params: Record<string, unknown>};
