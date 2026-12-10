// Where a job of the web runs (the cloud's docs/motor-central.md §3). Every job goes through runIsolated: today it runs
// right here, in this process, with its owner's keys reachable only from inside it (getKey in settings.ts, and the
// environment of every process it starts: jobEnv). The next step puts the jobs that run something written by the user
// or by the agent (agents, automations, renders) in a container of their own, from this same function: the container
// gets the project's folder, the shared files read-only and these keys as its environment, and nothing else.
//
// The central motor (CENTRAL) asks the account for the keys of each job's owner as it starts it (cloud.motorApi.keys),
// and they live only in that job's scope: never in the workspace's .env, a file or this process's environment. Off
// the central motor nothing changes: the keys are the workspace's .env, as always.
import {AsyncLocalStorage} from 'node:async_hooks';
import {KEYS} from '../shared/docs/keys.ts';
import type {ClaimedJob} from '../shared/docs/jobs.ts';
import {CENTRAL} from './workspace.ts';

export type JobScope = {job: ClaimedJob; project: string; keys: Record<string, string>};
const scope = new AsyncLocalStorage<JobScope>();

// The job whose work this is (it carries across awaits, timers and what that work starts in the background), or null.
export const currentJob = () => scope.getStore() ?? null;

// Only the keys the app knows, so a key of the account meant for something else (the agent's own credential, which the
// owner's plan decides) can't slip into a job's process.
export const knownKeys = (keys: Record<string, unknown>) => Object.fromEntries(Object.entries(keys).filter(([name, v]) => Object.hasOwn(KEYS, name) && typeof v === 'string' && v));

export function runIsolated<T>(job: ClaimedJob, project: string, keys: Record<string, string>, work: () => Promise<T> | T): Promise<T> {
  return scope.run({job, project, keys: knownKeys(keys) as Record<string, string>}, async () => work());
}

// The environment for a process started here: this one's, plus env. On the central motor no key comes from this
// process's environment or the workspace's .env (REEL_STUDIO_CENTRAL tells tools/keys.py): only those of the job it's
// for, if any.
export function jobEnv(env: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  if (!CENTRAL) return {...process.env, ...env};
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !Object.hasOwn(KEYS, name)));
  return {...clean, ...currentJob()?.keys, REEL_STUDIO_CENTRAL: '1', ...env};
}
