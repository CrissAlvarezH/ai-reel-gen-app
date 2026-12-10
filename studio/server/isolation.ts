// Where a job of the web runs (the cloud's docs/motor-central.md §3). Every job goes through runIsolated: it runs here,
// in this process, with its owner's keys reachable only from inside it (getKey in settings.ts, and the environment of
// every process it starts: jobEnv). What runs something written by the user or by the agent — an agent's turn (chats
// and automations), a carousel's render.sh, a video's npm install — starts through spawnIsolated: with
// REEL_STUDIO_ISOLATION=docker it runs in a container of its own (docker run --rm) that gets the job's project folder
// (read-write), what the app shares (tools, templates, styles, skills…) read-only, at the same paths as here, and its
// job's gate instead of keys (below), and nothing else: no other project, no file of this computer, no local network
// (container/entrypoint.sh closes it), as a user that isn't root, with limits of CPU, memory and time per class. With
// none (the default: the desktop app, a motor on its owner's Mac) it runs right here, as always.
//
// The central motor (CENTRAL) asks the account for the keys of each job's owner as it starts it (cloud.motorApi.keys),
// and they live only in that job's scope: never in the workspace's .env, a file or this process's environment. Off
// the central motor nothing changes: the keys are the workspace's .env, as always.
//
// The same answer brings the job's Claude credential (§5): the one its owner's plan allows (a subscription's token,
// their own API key or the service's, which is this motor's). Only a Claude process of that job gets it (agentEnv),
// and what each of the job's processes uses is metered here (meter) for the account to charge (§6).
//
// A job's container never gets a real key: it gets its job's gate (server/gate.ts), an address on this motor and a
// token of its own that's good while the job runs (gateVars). Through it its Claude, its tools' services and this
// motor's API (only its project) work, with the keys added outside the container and what they use metered there.
import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {KEYS} from '../shared/docs/keys.ts';
import type {ClaimedJob} from '../shared/docs/jobs.ts';
import {modelFor} from '../shared/docs/models.ts';
import {CENTRAL, PROJECT, ROOT, projectDir, serviceKey, userRoot} from './workspace.ts';

// The job's Claude credential as the account chose it from its owner's plan: kind, what goes in its environment (empty
// for the service's: this motor adds its own key), the model families the plan allows (none: all). error: why it has
// none (the plan wants the user's own key and there isn't one).
export type Credential = 'service' | 'own_key' | 'subscription';
export type JobCredential = {kind: Credential; env: Record<string, string>; models: string[]} | {error: string};

// What a job used, as the account's POST /api/motor/usage takes it (the cloud's services/usage.ts).
export type UsageKind = 'agent_tokens' | 'render_seconds' | 'scrape_items' | 'tts_chars';
export type UsageEvent = {kind: UsageKind; amount?: number; model?: string; credential?: Credential; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; provider?: string};

// token: its gate's (with isolation on the central motor). holds: what its work left going in the background (a research
// searching…), which the job waits for before it ends, so what that spends is the job's.
export type JobScope = {job: ClaimedJob; project: string; keys: Record<string, string>; claude: JobCredential | null; usage: Map<string, UsageEvent>; token?: string; holds: Set<Promise<unknown>>};
const scope = new AsyncLocalStorage<JobScope>();

// The job whose work this is (it carries across awaits, timers and what that work starts in the background), or null.
export const currentJob = () => scope.getStore() ?? null;
// fn as work of that job (the gate runs a call of its container's this way).
export const inJob = <T>(s: JobScope, fn: () => T): T => scope.run(s, fn);

// The live jobs by their gate's token: only while the job runs.
const tokens = new Map<string, JobScope>();
export const jobOfToken = (token: string) => (token.length >= 32 ? (tokens.get(token) ?? null) : null);

// Background work of the current job: it ends when that does.
export function hold(p: Promise<unknown>) {
  const s = currentJob();
  if (!s) return;
  const kept = p.catch(() => {}).finally(() => s.holds.delete(kept));
  s.holds.add(kept);
}
// Until the job's background work has ended (and what that started).
export async function settled(s: JobScope) {
  while (s.holds.size) await Promise.all([...s.holds]);
}

// Only the keys the app knows, so a key of the account meant for something else (the agent's own credential, which the
// owner's plan decides) can't slip into a job's process.
export const knownKeys = (keys: Record<string, unknown>) => Object.fromEntries(Object.entries(keys).filter(([name, v]) => Object.hasOwn(KEYS, name) && typeof v === 'string' && v));

// With isolation on the central motor the job gets its gate's token, gone when its work ends.
export async function runIsolated<T>(job: ClaimedJob, project: string, keys: Record<string, string>, work: () => Promise<T> | T, claude: JobCredential | null = null): Promise<T> {
  const s: JobScope = {job, project, keys: knownKeys(keys) as Record<string, string>, claude, usage: new Map(), holds: new Set()};
  if (CENTRAL && isolating()) tokens.set((s.token = randomBytes(32).toString('base64url')), s);
  try {
    return await scope.run(s, async () => work());
  } finally {
    if (s.token) tokens.delete(s.token);
  }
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
  return {...Object.fromEntries(Object.entries(process.env).filter(([name]) => !hidden(name))), ...jobVars(env)};
}
// What jobEnv adds to this process's environment: in a container, all of it besides what the runner sets.
export function jobVars(env: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  if (!CENTRAL) return {...env};
  const s = currentJob();
  return {...s?.keys, REEL_STUDIO_CENTRAL: '1', ...(s && usageFile ? {REEL_STUDIO_USAGE: usageFile(s)} : {}), ...env};
}
// Set by motor-jobs.ts (where the job's project lives).
let usageFile: ((s: JobScope) => string) | null = null;
export const setUsageFile = (fn: (s: JobScope) => string) => void (usageFile = fn);

// The environment of a Claude process: the job's, with its credential and nothing else. On the central motor a Claude
// process outside a job, or of a job with no credential, doesn't start: it would run on this computer's own login.
// CLAUDE_CODE_SUBPROCESS_ENV_SCRUB keeps the credential out of what the agent runs (its Bash, hooks), but not out of
// /proc/<pid>/environ of the Claude process, which they can read (same user): that's why a container gets its gate
// instead (gateVars).
export const agentEnv = (env: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => jobEnv(agentVars(env));
// What agentEnv adds: env and, on the central motor, the job's Claude credential.
export function agentVars(env: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  if (!CENTRAL) return {...env};
  return {...env, ...claudeCredential().env, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'};
}
// The current job's Claude credential, as the variables the CLI takes (ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN),
// or why it can't run an agent.
export function claudeCredential(s: JobScope | null = currentJob()): {kind: Credential; env: Record<string, string>} {
  const c = s?.claude;
  if (!c) throw Object.assign(new Error('el motor central no corre agentes fuera de un trabajo'), {status: 409});
  if ('error' in c) throw Object.assign(new Error(c.error), {status: 402});
  const key = c.kind === 'service' ? serviceKey('ANTHROPIC_API_KEY') : null;
  if (c.kind === 'service' && !key) throw Object.assign(new Error('el servicio no tiene su clave de Claude configurada: avísale a soporte'), {status: 503});
  return {kind: c.kind, env: key ? {ANTHROPIC_API_KEY: key} : c.env};
}

// Where the job gates listen, as a container reaches them (server/gate.ts sets it when it opens): the name of the
// gate's host in the container, the address docker maps it to (--add-host) and its port.
export type GateAddress = {host: string; ip: string; port: number};
let gateAt: GateAddress | null = null;
export const setGateAddress = (a: GateAddress | null) => void (gateAt = a);
export const gateAddress = () => gateAt;

// What a job's container gets instead of keys: its gate (the motor's API for its tools, REEL_STUDIO_URL, with the
// token in the path), the names of the keys the gate has for it (REEL_STUDIO_GATE_KEYS: tools/keys.py says which are
// missing) and, for Claude, the gate as its API with the token as its key. Never a real key, the motor's API or
// REEL_STUDIO_USAGE (the gate meters the voice itself).
export function gateVars(s: JobScope, claude: boolean): Record<string, string> {
  if (!s.token || !gateAt) throw Object.assign(new Error('la puerta de los trabajos no está abierta en el motor: revisa su log'), {status: 503});
  const base = `http://${gateAt.host}:${gateAt.port}/j/${s.token}`;
  const names = Object.keys(KEYS).filter((n) => s.keys[n] || serviceKey(n));
  const out: Record<string, string> = {REEL_STUDIO_CENTRAL: '1', REEL_STUDIO_URL: base, REEL_STUDIO_GATE: base, REEL_STUDIO_GATE_KEYS: names.join(',')};
  if (!claude) return out;
  claudeCredential(s); // the job has one, or its agent doesn't start
  return {...out, ANTHROPIC_BASE_URL: `${base}/anthropic`, ANTHROPIC_API_KEY: s.token, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'};
}
// Claude processes whose tokens the gate meters (a container's): not again from their output.
export const meteredByGate = new WeakSet<object>();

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

/* ───── Containers ───── */

export type Isolation = 'none' | 'docker';
export function isolationMode(value = process.env.REEL_STUDIO_ISOLATION): Isolation {
  const v = (value ?? '').trim() || 'none';
  if (v === 'none' || v === 'docker') return v;
  throw new Error(`REEL_STUDIO_ISOLATION=${value}: tiene que ser docker o none`);
}
export const ISOLATION = isolationMode();
export const isolating = () => ISOLATION === 'docker';

// What runs in a container, by what it spends: an agent's turn (which also renders its stills and videos), a render
// or an npm install.
export type RunnerClass = 'agent' | 'render';
export type Limits = {cpus: number; memory: string; minutes: number};
export const DEFAULT_LIMITS: Record<RunnerClass, Limits> = {
  agent: {cpus: 2, memory: '4g', minutes: 60},
  render: {cpus: 4, memory: '6g', minutes: 60},
};

// "cpus=2,memory=4g,minutes=30" (any of them) over base.
export function parseLimits(text: string | undefined, base: Limits): Limits {
  const out = {...base};
  for (const part of (text ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [k, v = ''] = part.split('=').map((s) => s.trim());
    if (k === 'cpus' && Number(v) > 0) out.cpus = Number(v);
    else if (k === 'memory' && /^\d+(\.\d+)?[bkmg]?$/i.test(v)) out.memory = v.toLowerCase();
    else if (k === 'minutes' && Number(v) > 0) out.minutes = Number(v);
    else throw new Error(`límite no válido: «${part}» (cpus=N, memory=4g, minutes=N)`);
  }
  return out;
}

export type RunnerConfig = {docker: string; image: string; network: string; limits: Record<RunnerClass, Limits>};
export function runnerConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  return {
    docker: env.REEL_STUDIO_DOCKER || 'docker',
    image: env.REEL_STUDIO_RUNNER_IMAGE || 'reel-studio-runner:latest',
    network: env.REEL_STUDIO_RUNNER_NETWORK || 'reel-studio-jobs',
    limits: {
      agent: parseLimits(env.REEL_STUDIO_RUNNER_AGENT, DEFAULT_LIMITS.agent),
      render: parseLimits(env.REEL_STUDIO_RUNNER_RENDER, DEFAULT_LIMITS.render),
    },
  };
}
const CONFIG = isolating() ? runnerConfig() : null;

export type Mount = {src: string; dst: string; readonly: boolean};
// What the app shares at the workspace's root that a job may read: the agent's instructions and skills, the tools,
// the templates and scripts, the built-in styles and formats, the shared settings. Never .env, .venv (the image has its
// own), .reel-studio (the index of every project) or users/ (everyone's projects).
export const SHARED = ['CLAUDE.md', 'LESSONS.md', '.claude', 'tools', 'template', 'carousel-template', 'scripts', 'styles', 'formats', 'config'];

// What a job's container sees, at the same paths as here (so paths in prompts, settings and the agent's sessions stay
// valid): its project, read-write; the shared files and its owner's own styles and formats, read-only. Only what exists
// (a missing source would be made, owned by root).
export function mountsFor(root: string, project: string, owner: string): Mount[] {
  const there = (p: string) => fs.existsSync(p);
  const ro = (p: string): Mount => ({src: p, dst: p, readonly: true});
  const out = SHARED.map((n) => path.join(root, n)).filter(there).map(ro);
  if (path.resolve(owner) !== path.resolve(root)) out.push(...['styles', 'formats'].map((n) => path.join(owner, n)).filter(there).map(ro));
  out.push({src: project, dst: project, readonly: false});
  return out;
}

// --mount takes comma-separated fields; a path with a comma or a quote goes quoted (CSV).
const field = (k: string, v: string) => (/[",]/.test(v) ? `"${k}=${v.replace(/"/g, '""')}"` : `${k}=${v}`);
const mountArg = (m: Mount) => ['type=bind', field('src', m.src), field('dst', m.dst), ...(m.readonly ? ['readonly'] : [])].join(',');

export type ContainerSpec = {
  name: string;
  image: string;
  network: string;
  limits: Limits;
  mounts: Mount[];
  cwd: string;
  env: string[]; // only the names: the values go in docker's own environment, never in its arguments (ps would show them)
  labels: Record<string, string>;
  hosts?: Record<string, string>; // name → address in its /etc/hosts (the job's gate)
  command: string[];
};

// What the entrypoint needs to close the network and drop root: then it lets go of all of them.
const CAPS = ['NET_ADMIN', 'SETUID', 'SETGID', 'SETPCAP'];

export function dockerArgs(s: ContainerSpec): string[] {
  return [
    'run', '--rm', '-i', '--init',
    '--name', s.name,
    ...Object.entries(s.labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
    '--network', s.network,
    '--sysctl', 'net.ipv6.conf.all.disable_ipv6=1',
    '--cpus', String(s.limits.cpus),
    '--memory', s.limits.memory,
    '--memory-swap', s.limits.memory,
    '--pids-limit', '1024',
    '--shm-size', '1g',
    '--cap-drop', 'ALL',
    ...CAPS.flatMap((c) => ['--cap-add', c]),
    '--security-opt', 'no-new-privileges',
    '--hostname', 'reel-job',
    ...Object.entries(s.hosts ?? {}).flatMap(([n, ip]) => ['--add-host', `${n}:${ip}`]),
    ...s.mounts.flatMap((m) => ['--mount', mountArg(m)]),
    '--workdir', s.cwd,
    ...s.env.flatMap((n) => ['--env', n]),
    s.image,
    ...s.command,
  ];
}

// The user the job runs as in the container: this process's, so what it writes here is this process's; never root.
export function runnerUser() {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  return uid === 0 ? {uid: 1000, gid: 1000} : {uid, gid};
}

// This computer's own addresses, closed to the container besides the private ranges (a public IP of a Linux server
// reaches its services).
export function hostAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `${a!.address}/32`);
}

// What docker's own client needs from this process to reach its daemon.
const CLIENT = ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY'];

// The container's whole environment: what the job adds (vars: jobVars, with agentVars' Claude credential for Claude), and
// where it keeps what it must (the agent's sessions, so a conversation resumes; npm's cache) inside its project, out of
// the sync (a dot folder).
export function containerEnv(project: string, vars: Record<string, string | undefined>, user = runnerUser()): Record<string, string> {
  const cache = path.join(project, '.reel-studio', '.cache');
  const all: Record<string, string | undefined> = {
    LANG: 'C.UTF-8',
    TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
    REEL_STUDIO_ROOT: ROOT,
    CLAUDE_CONFIG_DIR: path.join(cache, 'claude'),
    npm_config_cache: path.join(cache, 'npm'),
    ...vars,
    DISABLE_AUTOUPDATER: '1',
    REEL_RUNNER_UID: String(user.uid),
    REEL_RUNNER_GID: String(user.gid),
    REEL_RUNNER_BLOCK: hostAddresses().join(' '),
    ...(gateAt && vars.REEL_STUDIO_GATE ? {REEL_RUNNER_GATE_PORT: String(gateAt.port)} : {}),
  };
  // Docker's own client reads these from the same environment (HOME, PATH…): they stay its own, and the container's
  // come from the image and the entrypoint (HOME is /tmp/home there).
  return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === 'string' && !CLIENT.includes(e[0])));
}

const clientEnv = (vars: Record<string, string> = {}) => ({...vars, ...Object.fromEntries(CLIENT.filter((n) => process.env[n]).map((n) => [n, process.env[n]!]))});

// Containers started here that may still be there: removed when their process ends, when they run out of time, and
// when this process exits.
const live = new Set<string>();
const docker = () => CONFIG?.docker ?? 'docker';
export function removeContainer(name: string) {
  if (!live.delete(name)) return;
  spawn(docker(), ['rm', '-f', name], {stdio: 'ignore', env: clientEnv()}).on('error', () => {});
}
process.on('exit', () => {
  if (!live.size) return;
  try {
    execFileSync(docker(), ['rm', '-f', ...live], {stdio: 'ignore', timeout: 15_000, env: clientEnv()});
  } catch {
    /* docker isn't there anymore: the next start sweeps them (prepareRunner) */
  }
});

// A link the job left in its project that points out of it: inside its container it led nowhere, but the motor reads
// the project's files outside it (an export, a report) and would follow it to its own. Gone when the job's process
// ends. node_modules (its own links, and the shared Chrome's) and the dot folders (caches) aren't read by the motor.
export function dropEscapingLinks(project: string) {
  const inside = (p: string) => p === project || p.startsWith(project + path.sep);
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        let to = '';
        try {
          to = path.resolve(dir, fs.readlinkSync(abs));
        } catch {
          continue;
        }
        if (!inside(to)) fs.rmSync(abs, {force: true});
      } else if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) walk(abs);
    }
  };
  walk(project);
}

export const LABEL = 'reel-studio.runner';
let cpusHere = Infinity; // what docker's machine has (prepareRunner): asking for more is an error

// claude: a Claude process, which gets the job's Claude credential (agentEnv).
export type SpawnIsolatedOptions = {cwd: string; env?: Record<string, string | undefined>; detached?: boolean; claude?: boolean};
// A process that runs something of the user's or the agent's: in its job's container with isolation, here otherwise.
// The caller kills it as any other (killTree); its container goes with it.
export function spawnIsolated(cls: RunnerClass, file: string, args: string[], opts: SpawnIsolatedOptions): ChildProcessWithoutNullStreams {
  if (!CONFIG) return spawn(file, args, {cwd: opts.cwd, env: opts.claude ? agentEnv(opts.env) : jobEnv(opts.env), detached: opts.detached});
  const job = currentJob();
  const project = job?.project ?? PROJECT;
  if (!ROOT || !project) throw new Error('no hay proyecto en el que aislar este proceso');
  const dir = projectDir(project);
  const mounts = mountsFor(ROOT, dir, userRoot(project));
  const cwd = path.resolve(opts.cwd);
  if (cwd !== ROOT && !mounts.some((m) => cwd === m.dst || cwd.startsWith(m.dst + path.sep))) throw new Error(`${cwd} no está a la vista del contenedor`);
  // A job of the central motor gets its gate, never keys; anything else (no job) what it has, as before.
  const gated = !!job?.token;
  const env = containerEnv(dir, gated ? {...opts.env, ...gateVars(job, !!opts.claude)} : jobVars(opts.claude ? agentVars(opts.env) : opts.env));
  const limits = {...CONFIG.limits[cls], cpus: Math.min(CONFIG.limits[cls].cpus, cpusHere)};
  const name = `reel-${cls}-${(job?.job.id ?? 'local').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 24)}-${randomBytes(4).toString('hex')}`;
  const hosts = gated && gateAt ? {[gateAt.host]: gateAt.ip} : undefined;
  const spec: ContainerSpec = {name, image: CONFIG.image, network: CONFIG.network, limits, mounts, cwd, env: Object.keys(env), labels: {[LABEL]: cls, 'reel-studio.job': job?.job.id ?? ''}, hosts, command: [file, ...args]};
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, {recursive: true});
  fs.mkdirSync(env.npm_config_cache, {recursive: true});
  live.add(name);
  const p = spawn(docker(), dockerArgs(spec), {env: clientEnv(env), detached: opts.detached});
  const timer = setTimeout(() => {
    console.warn(`[aislamiento] ${name} pasó de ${limits.minutes} min: lo detengo`);
    removeContainer(name);
  }, limits.minutes * 60_000);
  timer.unref();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    removeContainer(name);
    dropEscapingLinks(dir);
  };
  p.on('exit', end).on('error', end);
  if (gated && opts.claude) meteredByGate.add(p);
  return p;
}

const run = (args: string[], timeout = 15_000) =>
  new Promise<string>((resolve, reject) => execFile(docker(), args, {timeout, env: clientEnv()}, (err, stdout, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve(String(stdout).trim()))));

// The address of the jobs' network on this computer (its gateway): where the gate listens on Linux. '' if none.
export const networkGateway = () => run(['network', 'inspect', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}', CONFIG?.network ?? 'reel-studio-jobs']).then((v) => v.split(' ').find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x)) ?? '', () => '');

// Before taking jobs with isolation: docker answers, the image is there, the jobs' network exists (made here if not:
// a bridge of its own, with no traffic between its containers), and the containers a previous run left are gone.
// Says what's missing; a job that needs a container fails with docker's own error.
export async function prepareRunner(): Promise<boolean> {
  if (!CONFIG) return true;
  try {
    cpusHere = Number(await run(['info', '--format', '{{.NCPU}}'])) || Infinity;
  } catch (e) {
    console.error(`[aislamiento] REEL_STUDIO_ISOLATION=docker pero docker no responde: ${(e as Error).message}`);
    return false;
  }
  const stale = (await run(['ps', '-aq', '--filter', `label=${LABEL}`]).catch(() => '')).split('\n').filter(Boolean);
  if (stale.length) await run(['rm', '-f', ...stale], 60_000).catch(() => {});
  try {
    await run(['image', 'inspect', '--format', '{{.Id}}', CONFIG.image]);
  } catch {
    console.error(`[aislamiento] no está la imagen ${CONFIG.image}: constrúyela con studio/scripts/build-runner-image.sh`);
    return false;
  }
  try {
    await run(['network', 'inspect', '--format', '{{.Id}}', CONFIG.network]);
  } catch {
    await run(['network', 'create', '--driver', 'bridge', '--opt', 'com.docker.network.bridge.enable_icc=false', '--label', `${LABEL}=network`, CONFIG.network]).catch((e) => console.error(`[aislamiento] no pude crear la red ${CONFIG.network}: ${(e as Error).message}`));
  }
  console.log(`[aislamiento] los agentes y renders corren en contenedores (${CONFIG.image}, red ${CONFIG.network})`);
  return true;
}
