// The job gate (the cloud's docs/motor-central.md §3 and §7): an HTTP server of the central motor, outside every
// container, that a job's container reaches by the address and port its firewall leaves open (container/entrypoint.sh)
// and with its job's token (isolation.ts gateVars: random, only in this process's memory, good while the job runs).
// Everything a container needs a key or this motor for goes through it, so no real key ever goes in:
//   /j/<token>/anthropic/…   Claude's API, for the job's Claude Code: the token goes out, the job's credential goes in
//                            (the service's key, its owner's own or the internal plan's subscription), and the tokens
//                            of each answer (JSON or a stream) are metered here.
//   /j/<token>/elevenlabs/…  the voice (tools/tts.py), with its owner's key or else the service's; its characters are
//                            metered here. And the image sources the tools call (pexels, pixabay, unsplash, openai),
//                            with its owner's key.
//   /j/<token>/api/…         this motor's API for its tools (ideas.py, research.py, social.py, sources.py, memory.py…
//                            the agent's curl too: REEL_STUDIO_URL is this), only what they use, always on the job's
//                            project (a project the call names that isn't it: 403), and as work of the job: what it
//                            spends (the scraper, an agent's answer) is the job's, and what it leaves going in the
//                            background the job waits for (isolation.ts hold).
// A token that isn't a live job's: 401. A path that isn't one of these: 404.
import http, {type IncomingMessage, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import * as account from './account.ts';
import * as insp from './inspiration.ts';
import {claudeCredential, hold, inJob, jobOfToken, meter, networkGateway, setGateAddress, type Credential, type JobScope} from './isolation.ts';
import {PROJECT, openProject, serviceKey} from './workspace.ts';
import {modelAllowed} from '../shared/docs/models.ts';

export type App = (req: IncomingMessage, res: ServerResponse) => void;
let app: App | null = null;
// This motor's own API (index.ts's express app): the gate hands it the calls it lets through.
export const useApp = (a: App) => void (app = a);

const MAX_BODY = 32 * 1024 * 1024;
// The name a container knows the gate by (its /etc/hosts: docker run --add-host).
export const GATE_HOST = 'reel-gate';

type Fail = Error & {status?: number};
const fail = (status: number, message: string): Fail => Object.assign(new Error(message), {status});

// Inspiración and Mi cuenta work on the open project as they go (their downloads, their processing): work of another
// project opens that one first, unless they're busy with the open one (opening another would stop them).
export function openFor(project: string) {
  if (project === PROJECT) return;
  if (insp.active() || account.active()) throw fail(409, 'tu equipo está trabajando en Inspiración o Mi cuenta de otro proyecto: espera a que termine');
  openProject(project);
}

/* ───── The services ───── */

// Where each service is. REEL_STUDIO_GATE_UPSTREAMS (name=url,…) points them elsewhere: only for tests, a fake one.
const UPSTREAMS: Record<string, string> = {
  anthropic: 'https://api.anthropic.com',
  elevenlabs: 'https://api.elevenlabs.io',
  pexels: 'https://api.pexels.com',
  pixabay: 'https://pixabay.com',
  unsplash: 'https://api.unsplash.com',
  openai: 'https://api.openai.com',
};
export function upstreams(text = process.env.REEL_STUDIO_GATE_UPSTREAMS): Record<string, string> {
  const out = {...UPSTREAMS};
  for (const part of (text ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [name, url] = [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)];
    if (Object.hasOwn(out, name) && /^https?:\/\//.test(url)) out[name] = url.replace(/\/+$/, '');
  }
  return out;
}
let upstream = upstreams();
export const setUpstreams = (u: Record<string, string>) => void (upstream = {...UPSTREAMS, ...u});

// How a service takes its key, and what of it a container may call (what the tools use; nothing that would spend
// without being metered, like Claude's batches, or tell about the account behind the key).
type Service = {
  key: string; // its name in KEYS (studio_keys)
  allow: (method: string, path: string) => boolean;
  auth: (h: Headers, url: URL, key: string) => void;
};
const SERVICES: Record<string, Service> = {
  elevenlabs: {
    key: 'ELEVENLABS_API_KEY',
    allow: (m, p) => (m === 'POST' && TTS.test(p)) || (m === 'GET' && /^\/v1\/(voices(\/[\w-]+)?|models)$/.test(p)),
    auth: (h, _u, k) => h.set('xi-api-key', k),
  },
  pexels: {key: 'PEXELS_API_KEY', allow: (m, p) => m === 'GET' && /^\/v1\/(search|curated|photos\/\d+)$/.test(p), auth: (h, _u, k) => h.set('authorization', k)},
  pixabay: {key: 'PIXABAY_API_KEY', allow: (m, p) => m === 'GET' && /^\/api\/(videos\/)?$/.test(p), auth: (_h, u, k) => u.searchParams.set('key', k)},
  unsplash: {key: 'UNSPLASH_ACCESS_KEY', allow: (m, p) => m === 'GET' && /^\/(search\/photos|photos\/[\w-]+(\/download)?)$/.test(p), auth: (h, _u, k) => h.set('authorization', `Client-ID ${k}`)},
  openai: {key: 'OPENAI_API_KEY', allow: (m, p) => m === 'POST' && /^\/v1\/images\/(generations|edits)$/.test(p), auth: (h, _u, k) => h.set('authorization', `Bearer ${k}`)},
};
const TTS = /^\/v1\/text-to-speech\/[\w-]+(\/stream)?(\/with-timestamps)?$/;
// Claude's Messages API and the list of models; never batches or files (they'd spend outside a metered answer).
const CLAUDE = (m: string, p: string) => (m === 'POST' && /^\/v1\/messages(\/count_tokens)?$/.test(p)) || (m === 'GET' && /^\/v1\/models(\/[\w.-]+)?$/.test(p));

// A job's key for a service: its owner's, else the service's (only those it has: ElevenLabs, the scraper).
function keyFor(s: JobScope, name: string): {value: string; credential: Credential} | null {
  if (s.keys[name]) return {value: s.keys[name], credential: 'own_key'};
  const svc = serviceKey(name);
  return svc ? {value: svc, credential: 'service'} : null;
}

// What the client sent that never goes on: its credential (the token), hop-by-hop headers, its encoding (the gate reads
// what comes back), cookies, and the project header (the API's, set by the gate).
const DROP = new Set(['host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect', 'content-length', 'accept-encoding', 'authorization', 'x-api-key', 'xi-api-key', 'cookie', 'x-reel-studio-project', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']);
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'set-cookie']);

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_BODY) {
        reject(fail(413, 'la petición es demasiado grande'));
        req.destroy();
      } else parts.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

// What a Claude answer used: its model and tokens, from the JSON or as the stream goes (message_start brings the input
// and the cache; message_delta the output so far, and in newer versions the rest too: each says the total).
type Tokens = {input: number; output: number; cacheRead: number; cacheWrite: number};
type ClaudeUsage = {input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number};
export function claudeMeter(onDone: (model: string | undefined, t: Tokens) => void) {
  let model: string | undefined;
  const t: Tokens = {input: 0, output: 0, cacheRead: 0, cacheWrite: 0};
  const n = (v: unknown, was: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : was);
  const add = (u: ClaudeUsage | undefined) => {
    if (!u) return;
    t.input = n(u.input_tokens, t.input);
    t.output = n(u.output_tokens, t.output);
    t.cacheRead = n(u.cache_read_input_tokens, t.cacheRead);
    t.cacheWrite = n(u.cache_creation_input_tokens, t.cacheWrite);
  };
  const event = (e: {type?: string; model?: string; usage?: ClaudeUsage; message?: {model?: string; usage?: ClaudeUsage}}) => {
    if (e.type === 'message_start') {
      model = e.message?.model ?? model;
      add(e.message?.usage);
    } else if (e.type === 'message_delta') add(e.usage);
    else if (e.type === 'message') {
      model = e.model ?? model;
      add(e.usage);
    }
  };
  let sse = false;
  let rest = '';
  const decoder = new TextDecoder();
  let done = false;
  return {
    stream: (yes: boolean) => void (sse = yes),
    chunk(b: Uint8Array) {
      rest += decoder.decode(b, {stream: true});
      if (!sse) return;
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      for (const l of lines) line(l);
    },
    end() {
      if (done) return;
      done = true;
      rest += decoder.decode();
      if (sse) line(rest);
      else
        try {
          event(JSON.parse(rest));
        } catch {
          /* not an answer */
        }
      if (t.input + t.output + t.cacheRead + t.cacheWrite > 0) onDone(model, t);
    },
  };
  function line(l: string) {
    if (!l.startsWith('data:')) return;
    try {
      event(JSON.parse(l.slice(5)));
    } catch {
      /* not JSON: a comment, a ping */
    }
  }
}

// The answer of a service, as it comes, to the container, feeding a meter.
async function relay(res: ServerResponse, r: Response, m: {chunk: (b: Uint8Array) => void; end: () => void} | null) {
  const headers: Record<string, string> = {};
  r.headers.forEach((v, k) => {
    if (!HOP.has(k)) headers[k] = v;
  });
  res.writeHead(r.status, headers);
  try {
    if (r.body) for await (const b of r.body as unknown as AsyncIterable<Uint8Array>) {
      res.write(b);
      m?.chunk(b);
    }
  } finally {
    m?.end();
    res.end();
  }
}

async function service(req: IncomingMessage, res: ServerResponse, s: JobScope, name: string, rest: string) {
  const method = req.method ?? 'GET';
  const asked = new URL(rest || '/', 'http://x');
  const path = asked.pathname;
  const url = new URL(upstream[name] + path + asked.search);
  const claude = name === 'anthropic';
  if (!(claude ? CLAUDE(method, path) : SERVICES[name].allow(method, path))) throw fail(403, `la puerta no deja pasar ${method} ${path} a ${name}`);
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (!DROP.has(k) && typeof v === 'string') h.set(k, v);
  h.set('accept-encoding', 'identity');
  let m: ReturnType<typeof claudeMeter> | null = null;
  let done: (() => void) | null = null; // what to meter once the service said yes
  if (claude) {
    const c = claudeCredential(s);
    const model = body?.length && path.startsWith('/v1/messages') ? json(body).model : undefined;
    const models = s.claude && !('error' in s.claude) ? s.claude.models : [];
    if (typeof model === 'string' && !modelAllowed(model, models)) throw fail(403, `tu plan no incluye el modelo ${model}`);
    if (c.env.CLAUDE_CODE_OAUTH_TOKEN) {
      h.set('authorization', `Bearer ${c.env.CLAUDE_CODE_OAUTH_TOKEN}`);
      h.set('anthropic-beta', [...new Set([...(h.get('anthropic-beta') ?? '').split(',').map((x) => x.trim()).filter(Boolean), 'oauth-2025-04-20'])].join(','));
    } else h.set('x-api-key', c.env.ANTHROPIC_API_KEY);
    if (method === 'POST' && path === '/v1/messages') m = claudeMeter((model, t) => meter({kind: 'agent_tokens', model, ...t, credential: c.kind}, s));
  } else {
    const svc = SERVICES[name];
    const key = keyFor(s, svc.key);
    if (!key) throw fail(409, `Falta ${svc.key}: ponla en tus claves de Reel Studio`);
    svc.auth(h, url, key.value);
    // The voice is charged by the characters asked for (what ElevenLabs charges), once it said yes.
    if (name === 'elevenlabs' && method === 'POST' && TTS.test(path)) {
      const chars = [...String(json(body).text ?? '')].length;
      if (chars) done = () => meter({kind: 'tts_chars', amount: chars, provider: 'elevenlabs', credential: key.credential}, s);
    }
  }
  const r = await call(url, method, h, body, res);
  if (r.ok) done?.();
  if (m && r.ok) m.stream((r.headers.get('content-type') ?? '').includes('text/event-stream'));
  return relay(res, r, m && r.ok ? m : null);
}

const json = (b: Buffer | undefined): Record<string, unknown> => {
  try {
    const v = JSON.parse(b?.toString('utf8') ?? '') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    throw fail(400, 'el cuerpo de la petición no es JSON');
  }
};

// The service's answer; if the container lets go, so does the call.
function call(url: URL, method: string, headers: Headers, body: Buffer | undefined, res: ServerResponse) {
  const ctrl = new AbortController();
  res.on('close', () => !res.writableFinished && ctrl.abort());
  return fetch(url, {method, headers, body, redirect: 'manual', signal: ctrl.signal}).catch((e: Error) => {
    throw fail(502, `${url.host} no respondió: ${e.message}`);
  });
}

/* ───── This motor's API ───── */

// What the tools and the agent use of it (tools/ideas.py, research.py, social.py, sources.py, memory.py; its
// instructions, its move to a video and the script's reviews by curl). Nothing that starts a conversation of the open
// project, changes its settings or reaches another project. bg: it may leave work going (Mi cuenta, Inspiración), which
// the job then waits for. check: what else it needs.
type Route = {methods: string[]; path: RegExp; not?: RegExp; open?: boolean; bg?: boolean; check?: (s: JobScope, path: string, method: string) => void};
const ALL = ['GET', 'POST', 'PUT', 'DELETE'];
export const API: Route[] = [
  {methods: ALL, path: /^\/api\/ideas(\/|$)/},
  {methods: ALL, path: /^\/api\/research(\/|$)/, not: /^\/api\/research\/[^/]+\/ideas$/},
  {methods: ['GET'], path: /^\/api\/research-settings$/},
  {methods: ALL, path: /^\/api\/sources(\/|$)/, not: /^\/api\/sources\/(new|extract|apify|[^/]+\/configure)$/},
  // An Apify actor of its choosing spends without a meter: only on its owner's own key.
  {methods: ['POST'], path: /^\/api\/sources\/apify$/, check: (s) => {
    if (!s.keys.APIFY_TOKEN) throw fail(402, 'en el servicio, sources.py apify necesita tu propia clave de Apify');
  }},
  {methods: ALL, path: /^\/api\/source-items(\/|$)/, not: /\/idea$/},
  // An automation's memory, but not emptying it all (the page's).
  {methods: ALL, path: /^\/api\/automations\/[^/]+\/memory(\/|$)/, check: (_s, p, m) => {
    if (m === 'DELETE' && p.endsWith('/memory')) throw fail(403, 'la memoria entera solo se borra desde la página');
  }},
  {methods: ['POST'], path: /^\/api\/social\/(cost|reels|reel|profile)$/},
  {methods: ['GET'], path: /^\/api\/account(\/reels(\/[\w-]+)?|\/refresh-cost)?$/, open: true},
  {methods: ['POST'], path: /^\/api\/account\/(estimate|fetch|reels\/analyse|reels\/stop)$/, open: true, bg: true},
  {methods: ['GET'], path: /^\/api\/inspiration(\/list\/[\w.-]+)?$/, open: true},
  {methods: ['POST'], path: /^\/api\/inspiration\/accounts\/[\w.-]+\/(process|stop)$/, open: true, bg: true},
  {methods: ['GET', 'POST'], path: /^\/api\/reels\/[^/]+\/(hook-check|audience-check)$/},
  {methods: ['GET'], path: /^\/api\/chat\/[^/]+\/instructions$/},
  // Only its own conversation moves to a video.
  {methods: ['POST'], path: /^\/api\/chat\/_general\/[^/]+\/move$/, check: (s, p) => {
    if (p.split('/')[4] !== s.job.params.chat) throw fail(403, 'solo se mueve la conversación de este turno');
  }},
];
export const routeOf = (method: string, path: string) => API.find((r) => r.methods.includes(method) && r.path.test(path) && !r.not?.test(path)) ?? null;

const until = async (busy: () => boolean) => {
  while (busy()) await new Promise((r) => setTimeout(r, 3000));
};

async function api(req: IncomingMessage, res: ServerResponse, s: JobScope, rest: string) {
  if (!app) throw fail(503, 'el motor aún no está listo');
  const url = new URL(rest, 'http://gate');
  const method = req.method ?? 'GET';
  const path = decodeURIComponent(url.pathname);
  if (path.includes('..')) throw fail(404, 'la puerta no da eso');
  const route = routeOf(method, path);
  if (!route) throw fail(404, `la puerta no da ${method} ${url.pathname}`);
  // The job's project, always: one the call names that isn't it is refused, not ignored.
  const named = [url.searchParams.get('project'), req.headers['x-reel-studio-project']].filter((v): v is string => typeof v === 'string' && !!v);
  if (named.some((p) => p !== s.project)) throw fail(403, 'esta puerta es solo del proyecto de este trabajo');
  url.searchParams.set('project', s.project);
  req.headers['x-reel-studio-project'] = s.project;
  route.check?.(s, path, method);
  req.url = url.pathname + url.search;
  // Read here, so the API runs it all as the job's work: its own parser would go on from the socket's events, outside it.
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  Object.assign(req, {body: body?.length ? json(body) : {}, _body: true});
  inJob(s, () => {
    // Mi cuenta and Inspiración work on the open project: the job's, if they aren't busy with another one.
    if (route.open) openFor(s.project);
    if (route.bg) res.on('finish', () => inJob(s, () => hold(until(() => account.active() || insp.active()))));
    app!(req, res);
  });
}

/* ───── The server ───── */

const deny = (res: ServerResponse, claude: boolean, e: Fail) => {
  const status = e.status && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (res.headersSent) return void res.destroy();
  // Claude's CLI shows an error the way its API says it.
  const body = claude ? {type: 'error', error: {type: status === 401 ? 'authentication_error' : status === 403 ? 'permission_error' : 'api_error', message: e.message}} : {error: e.message};
  res.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(body));
};

export async function handle(req: IncomingMessage, res: ServerResponse) {
  const m = /^\/j\/([\w-]+)(\/[^/?]+)?(.*)$/.exec(req.url ?? '');
  const name = m?.[2]?.slice(1) ?? '';
  const claude = name === 'anthropic';
  try {
    const s = m ? jobOfToken(m[1]) : null;
    if (!s) throw fail(401, 'esta llave no es de un trabajo en marcha');
    if (name === 'api') return await api(req, res, s, `/api${m![3]}`);
    if (claude || Object.hasOwn(SERVICES, name)) return await service(req, res, s, name, m![3]);
    throw fail(404, 'la puerta no da eso');
  } catch (e) {
    if (!(e instanceof Error) || !(e as Fail).status) console.warn('[puerta]', (e as Error).message);
    deny(res, claude, e as Fail);
  }
}

// Where it listens: on macOS (Docker Desktop, colima) this computer's loopback, which a container reaches as docker's
// host-gateway; on Linux the address of the jobs' network on this computer (its gateway), which the containers reach
// and nothing outside does. REEL_STUDIO_GATE_LISTEN says another; REEL_STUDIO_GATE_PORT a port (any free one by default).
let server: http.Server | null = null;
export async function openGate(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (server) return true;
  const linux = process.platform === 'linux';
  const listen = env.REEL_STUDIO_GATE_LISTEN || (linux ? await networkGateway() : '127.0.0.1');
  if (!listen) {
    console.error('[puerta] no sé en qué dirección escuchar (la red de los trabajos no tiene puerta): REEL_STUDIO_GATE_LISTEN');
    return false;
  }
  const s = http.createServer((req, res) => void handle(req, res));
  s.requestTimeout = 0; // a turn's answer streams for minutes
  const ok = await new Promise<boolean>((resolve) => {
    s.once('error', (e) => (console.error(`[puerta] no pude abrirla en ${listen}: ${e.message}`), resolve(false)));
    s.listen(Number(env.REEL_STUDIO_GATE_PORT) || 0, listen, () => resolve(true));
  });
  if (!ok) return false;
  server = s;
  const port = (s.address() as AddressInfo).port;
  setGateAddress({host: GATE_HOST, ip: linux ? listen : 'host-gateway', port});
  console.log(`[puerta] los contenedores llegan al motor solo por ${listen}:${port}, con la llave de su trabajo`);
  return true;
}
export function closeGate() {
  server?.close();
  server?.closeAllConnections();
  server = null;
  setGateAddress(null);
}
