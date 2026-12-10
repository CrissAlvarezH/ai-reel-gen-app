// Where a job of the web runs (the cloud's docs/motor-central.md §3). Every job goes through runIsolated: today it runs
// right here, in this process, with its owner's keys reachable only from inside it (getKey in settings.ts, and the
// environment of every process it starts: jobEnv). The next step puts the jobs that run something written by the user
// or by the agent (agents, automations, renders) in a container of their own, from this same function: the container
// gets the project's folder, the shared files read-only and these keys as its environment, and nothing else.
//
// The central motor (CENTRAL) asks the account for the keys of each job's owner as it starts it (cloud.motorApi.keys),
// and they live only in that job's scope: never in the workspace's .env, a file or this process's environment. Off
// the central motor nothing changes: the keys are the workspace's .env, as always.
//
// The same answer brings the job's Claude credential (§5): the one its owner's plan allows (a subscription's token,
// their own API key or the service's, which is this motor's). Only a Claude process of that job gets it (agentEnv),
// and what each of the job's processes uses is metered here (meter) for the account to charge (§6).
import {AsyncLocalStorage} from 'node:async_hooks';
import {KEYS} from '../shared/docs/keys.ts';
import type {ClaimedJob} from '../shared/docs/jobs.ts';
import {modelFor} from '../shared/docs/models.ts';
import {CENTRAL, serviceKey} from './workspace.ts';

// The job's Claude credential as the account chose it from its owner's plan: kind, what goes in its environment (empty
// for the service's: this motor adds its own key), the model families the plan allows (none: all). error: why it has
// none (the plan wants the user's own key and there isn't one).
export type Credential = 'service' | 'own_key' | 'subscription';
export type JobCredential = {kind: Credential; env: Record<string, string>; models: string[]} | {error: string};

// What a job used, as the account's POST /api/motor/usage takes it (the cloud's services/usage.ts).
export type UsageKind = 'agent_tokens' | 'render_seconds' | 'scrape_items' | 'tts_chars';
export type UsageEvent = {kind: UsageKind; amount?: number; model?: string; credential?: Credential; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; provider?: string};

export type JobScope = {job: ClaimedJob; project: string; keys: Record<string, string>; claude: JobCredential | null; usage: Map<string, UsageEvent>};
const scope = new AsyncLocalStorage<JobScope>();

// The job whose work this is (it carries across awaits, timers and what that work starts in the background), or null.
export const currentJob = () => scope.getStore() ?? null;

// Only the keys the app knows, so a key of the account meant for something else (the agent's own credential, which the
// owner's plan decides) can't slip into a job's process.
export const knownKeys = (keys: Record<string, unknown>) => Object.fromEntries(Object.entries(keys).filter(([name, v]) => Object.hasOwn(KEYS, name) && typeof v === 'string' && v));

export function runIsolated<T>(job: ClaimedJob, project: string, keys: Record<string, string>, work: () => Promise<T> | T, claude: JobCredential | null = null): Promise<T> {
  return scope.run({job, project, keys: knownKeys(keys) as Record<string, string>, claude, usage: new Map()}, async () => work());
}

// What no process of a job may inherit from this one on the central motor: the motor's own credential and keys, and
// any Claude credential (a job gets only its own, through agentEnv).
const CLAUDE_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
const hidden = (name: string) => Object.hasOwn(KEYS, name) || CLAUDE_KEYS.includes(name) || name === 'REEL_STUDIO_MOTOR_TOKEN' || name.startsWith('REEL_STUDIO_SERVICE_');

// The environment for a process started here: this one's, plus env. On the central motor no key comes from this
// process's environment or the workspace's .env (REEL_STUDIO_CENTRAL tells tools/keys.py): only those of the job it's
// for, if any. REEL_STUDIO_USAGE: the file where a tool of the job writes what it used (tools/tts.py, its characters).
export function jobEnv(env: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  if (!CENTRAL) return {...process.env, ...env};
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !hidden(name)));
  const s = currentJob();
  return {...clean, ...s?.keys, REEL_STUDIO_CENTRAL: '1', ...(s && usageFile ? {REEL_STUDIO_USAGE: usageFile(s)} : {}), ...env};
}
// Set by motor-jobs.ts (where the job's project lives).
let usageFile: ((s: JobScope) => string) | null = null;
export const setUsageFile = (fn: (s: JobScope) => string) => void (usageFile = fn);

// The environment of a Claude process: the job's, with its credential and nothing else. On the central motor a Claude
// process outside a job, or of a job with no credential, doesn't start: it would run on this computer's own login.
// CLAUDE_CODE_SUBPROCESS_ENV_SCRUB keeps the credential out of what the agent runs (its Bash, hooks).
export function agentEnv(env: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  if (!CENTRAL) return jobEnv(env);
  const c = currentJob()?.claude;
  if (!c) throw Object.assign(new Error('el motor central no corre agentes fuera de un trabajo'), {status: 409});
  if ('error' in c) throw Object.assign(new Error(c.error), {status: 402});
  const key = c.kind === 'service' ? serviceKey('ANTHROPIC_API_KEY') : null;
  if (c.kind === 'service' && !key) throw Object.assign(new Error('el servicio no tiene su clave de Claude configurada: avísale a soporte'), {status: 503});
  return jobEnv({...env, ...(key ? {ANTHROPIC_API_KEY: key} : c.env), CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'});
}

// The model a Claude turn of this job runs on: as asked, unless the job's plan doesn't allow it (then its best).
export function jobModel(model: string | undefined): string | undefined {
  const c = currentJob()?.claude;
  return CENTRAL && c && !('error' in c) ? modelFor(model, c.models) : model;
}
export const jobCredential = (): Credential | undefined => {
  const c = currentJob()?.claude;
  return c && !('error' in c) ? c.kind : undefined;
};

// Adds what the job's work used to its total, one line per kind, model, credential and provider (a job may run many
// turns): the account gets the totals when the job ends.
export function meter(e: UsageEvent, s: JobScope | null = currentJob()) {
  if (!s) return;
  const id = [e.kind, e.model ?? '', e.credential ?? '', e.provider ?? ''].join('|');
  const was = s.usage.get(id);
  const add = (a?: number, b?: number) => (a == null && b == null ? undefined : (a ?? 0) + (b ?? 0));
  s.usage.set(id, was ? {...was, amount: add(was.amount, e.amount), input: add(was.input, e.input), output: add(was.output, e.output), cacheRead: add(was.cacheRead, e.cacheRead), cacheWrite: add(was.cacheWrite, e.cacheWrite)} : {...e});
}

// A key's own: the job's owner's (own_key) or, for the scraper's when they have none, the service's.
export function keyOf(name: string): {value: string; credential: Credential} | null {
  const own = currentJob()?.keys[name];
  if (own) return {value: own, credential: 'own_key'};
  const svc = currentJob() ? serviceKey(name) : null;
  return svc ? {value: svc, credential: 'service'} : null;
}

// One line of Claude Code's stream-json or json output: what its turn used, by model, metered to that job. The result
// line has it all (modelUsage, its subagents too); an older CLI only its main model's usage, with the model from init.
type ResultLine = {type?: string; subtype?: string; model?: string; usage?: {input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number}; modelUsage?: Record<string, {inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number}>};
export function claudeUsage(line: ResultLine, model: string | undefined): UsageEvent[] {
  if (line.type !== 'result') return [];
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const events = line.modelUsage && Object.keys(line.modelUsage).length
    ? Object.entries(line.modelUsage).map(([m, u]) => ({model: m, input: n(u.inputTokens), output: n(u.outputTokens), cacheRead: n(u.cacheReadInputTokens), cacheWrite: n(u.cacheCreationInputTokens)}))
    : [{model, input: n(line.usage?.input_tokens), output: n(line.usage?.output_tokens), cacheRead: n(line.usage?.cache_read_input_tokens), cacheWrite: n(line.usage?.cache_creation_input_tokens)}];
  return events.filter((e) => e.input + e.output + e.cacheRead + e.cacheWrite > 0).map((e) => ({kind: 'agent_tokens' as const, ...e}));
}

// Follows a Claude process's output and meters each turn's tokens to the job that started it (with its credential).
export function meterClaude(out: NodeJS.ReadableStream) {
  const s = currentJob();
  if (!s) return;
  const credential = jobCredential();
  let model: string | undefined;
  let rest = '';
  out.on('data', (d: Buffer | string) => {
    const lines = (rest + d).split('\n');
    rest = lines.pop() ?? '';
    for (const l of lines) {
      if (!l.includes('"type":"result"') && !l.includes('"subtype":"init"')) continue;
      try {
        const e = JSON.parse(l) as ResultLine;
        if (e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string') model = e.model;
        for (const u of claudeUsage(e, model)) meter({...u, ...(credential ? {credential} : {})}, s);
      } catch {
        /* not a whole JSON line */
      }
    }
  });
  out.on('end', () => {
    if (!rest.includes('"type":"result"')) return;
    try {
      for (const u of claudeUsage(JSON.parse(rest), model)) meter({...u, ...(credential ? {credential} : {})}, s);
    } catch {
      /* cut short */
    }
  });
}
