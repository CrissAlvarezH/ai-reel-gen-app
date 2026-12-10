// The job gate (gate.ts, the cloud's docs/motor-central.md §3): a container's only way to Claude, ElevenLabs, the image
// sources and this motor's API, with its job's token. Fake services stand in for Anthropic and ElevenLabs (nothing real
// is called) and record what reached them: the real credential and never the token, the tokens of a JSON answer and of
// a stream, the voice's characters, the API only on the job's project, and nothing for a token that isn't a live job's.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'reel-gate-')));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
process.env.REEL_STUDIO_MOTOR = '1';
process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
process.env.REEL_STUDIO_ISOLATION = 'docker';
process.env.REEL_STUDIO_DOCKER = '/bin/false';
process.env.REEL_STUDIO_SERVICE_ANTHROPIC_API_KEY = 'sk-ant-del-servicio';
process.env.REEL_STUDIO_SERVICE_ELEVENLABS_API_KEY = 'xi-del-servicio';

const workspace = await import('./workspace.ts');
const isolation = await import('./isolation.ts');
const gate = await import('./gate.ts');

const A = '11111111-2222-4333-8444-555555555555';
const B = '66666666-7777-4888-9999-000000000000';
workspace.placeProject(A, 7);
workspace.placeProject(B, 9);
for (const id of [A, B]) {
  fs.mkdirSync(workspace.projectDir(id), {recursive: true});
  fs.writeFileSync(path.join(workspace.projectDir(id), 'project.json'), '{"name":"x"}');
}
const job = (id: string, project = A, params: Record<string, unknown> = {}) => ({id, projectId: project, ownerId: project === A ? 7 : 9, type: 'chat.turn' as const, params});

// The fake services: what reached them, and an answer like the real one's.
type Seen = {method: string; url: string; headers: http.IncomingHttpHeaders; body: string};
let seen: Seen[] = [];
const SSE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"usage":{"input_tokens":1200,"cache_read_input_tokens":3000,"cache_creation_input_tokens":500,"output_tokens":1}}}',
  '',
  'event: ping',
  'data: {"type": "ping"}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hola"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":40}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":87}}',
  '',
  'event: message_stop',
  'data: {"type":"message_stop"}',
  '',
  '',
].join('\n');
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    seen.push({method: req.method!, url: req.url!, headers: req.headers, body});
    const at = new URL(req.url!, 'http://x').pathname;
    if (req.headers['x-fail']) return void res.writeHead(529, {'content-type': 'application/json'}).end('{"type":"error","error":{"type":"overloaded_error","message":"x"}}');
    if (at === '/v1/messages' && JSON.parse(body).stream) {
      res.writeHead(200, {'content-type': 'text/event-stream'});
      // In pieces that cut lines in half, as a network does.
      for (let i = 0; i < SSE.length; i += 37) {
        res.write(SSE.slice(i, i + 37));
        await new Promise((r) => setTimeout(r, 1));
      }
      return void res.end();
    }
    if (at === '/v1/messages') return void res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({id: 'msg_2', type: 'message', model: 'claude-haiku-5-5', content: [{type: 'text', text: 'ok'}], usage: {input_tokens: 30, output_tokens: 5}}));
    if (at === '/v1/messages/count_tokens') return void res.writeHead(200, {'content-type': 'application/json'}).end('{"input_tokens":30}');
    res.writeHead(200, {'content-type': 'application/json'}).end('{"audio_base64":"AAAA","alignment":{},"hits":[]}');
  });
});
await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
gate.setUpstreams({anthropic: up, elevenlabs: up, pixabay: up});

// This motor's API (an express app with its JSON parser, like index.ts's), as the gate hands it a call: what it got
// and whose job's work it ran as, also after an await.
const {default: express} = await import('express');
const app = express();
app.use(express.json());
app.use(async (req, res) => {
  await new Promise((r) => setTimeout(r, 1));
  res.json({url: req.url, project: req.headers['x-reel-studio-project'], job: isolation.currentJob()?.job.id ?? null, body: req.body});
});
gate.useApp(app);

assert.ok(await gate.openGate({REEL_STUDIO_GATE_LISTEN: '127.0.0.1'}));
const at = isolation.gateAddress()!;
after(() => {
  gate.closeGate();
  upstream.close();
  upstream.closeAllConnections();
});
const GATE = `http://127.0.0.1:${at.port}`;
const call = (p: string, init: RequestInit = {}) => fetch(GATE + p, init);
const post = (p: string, body: unknown, headers: Record<string, string> = {}) => call(p, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});

const own = {kind: 'own_key' as const, env: {ANTHROPIC_API_KEY: 'sk-ant-de-ana'}, models: []};
const service = {kind: 'service' as const, env: {}, models: ['haiku', 'sonnet']};
const subscription = {kind: 'subscription' as const, env: {CLAUDE_CODE_OAUTH_TOKEN: 'oat-del-interno'}, models: []};

// fn while the job runs, with its token and its scope (its usage).
function during<T>(j: ReturnType<typeof job>, keys: Record<string, string>, credential: Parameters<typeof isolation.runIsolated>[4], fn: (token: string, s: import('./isolation.ts').JobScope) => Promise<T>) {
  return isolation.runIsolated(j, j.projectId, keys, () => {
    const s = isolation.currentJob()!;
    return fn(s.token!, s);
  }, credential);
}
const usage = (s: import('./isolation.ts').JobScope) => [...s.usage.values()];

test('the gate listens where the containers reach it, by a name of their own', () => {
  assert.equal(at.host, 'reel-gate');
  assert.equal(at.ip, process.platform === 'linux' ? '127.0.0.1' : 'host-gateway');
  assert.ok(at.port > 0);
});

test("a token that isn't a live job's gets nothing", async () => {
  for (const p of ['/j/x/api/ideas', '/j/' + 'a'.repeat(43) + '/api/ideas', '/api/ideas', '/']) assert.equal((await call(p)).status, 401, p);
  const old = await during(job('j-fin'), {}, own, async (token) => {
    assert.equal((await call(`/j/${token}/api/ideas`)).status, 200);
    return token;
  });
  assert.equal((await call(`/j/${old}/api/ideas`)).status, 401, 'gone when its job ends');
  const r = await post(`/j/${old}/anthropic/v1/messages`, {model: 'claude-haiku-5-5', messages: []});
  assert.equal(r.status, 401);
  assert.equal(((await r.json()) as {type: string}).type, 'error', "said as Claude's API says it, for its CLI");
});

test("the API is the job's project only, as the job's work, and only what the tools use", async () => {
  await during(job('j-api', A, {chat: 'c1'}), {}, own, async (token) => {
    const get = async (p: string, init: RequestInit = {}) => {
      const r = await call(`/j/${token}${p}`, init);
      return {status: r.status, body: (await r.json()) as {url?: string; project?: string; job?: string; error?: string; body?: unknown}};
    };
    const r = await get('/api/ideas');
    assert.equal(r.status, 200);
    assert.equal(r.body.url, `/api/ideas?project=${A}`, 'its project, named for it');
    assert.equal(r.body.project, A, 'also as the header Mi cuenta and Inspiración read');
    assert.equal(r.body.job, 'j-api', "run as the job's work: what it spends is the job's");
    const searched = await get(`/api/research/abc/search?project=${A}`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"top":3}'});
    assert.deepEqual(searched.body, {url: `/api/research/abc/search?project=${A}`, project: A, job: 'j-api', body: {top: 3}}, 'a POST with its JSON, as the job too');
    assert.equal((await get(`/api/ideas?project=${B}`)).status, 403, 'another project is refused, not ignored');
    assert.equal((await get('/api/ideas', {headers: {'x-reel-studio-project': B}})).status, 403);
    for (const p of ['/api/settings', '/api/projects', '/api/sync/x/run', '/api/cloud/session', '/api/research/abc/ideas', '/api/sources/new', '/files/uno/x.mp4', '/api/ideas/../settings', '/api/chat/_general/c1'])
      assert.equal((await get(p, {method: p.includes('new') || p.includes('ideas') ? 'POST' : 'GET'})).status, 404, p);
    assert.equal((await get('/api/automations/a1/memory', {method: 'DELETE'})).status, 403, 'not emptying a memory');
    assert.equal((await get('/api/automations/a1/memory/e1', {method: 'DELETE'})).status, 200);
    assert.equal((await get('/api/sources/apify', {method: 'POST'})).status, 402, "Apify's service key runs no actor of its choosing");
    assert.equal((await get('/api/chat/_general/c1/move', {method: 'POST'})).status, 200, 'its own conversation moves');
    assert.equal((await get('/api/chat/_general/c2/move', {method: 'POST'})).status, 403, 'not another');
  });
  // B's job sees B, with the same routes.
  await during(job('j-b', B), {}, own, async (token) => {
    const r = (await (await call(`/j/${token}/api/ideas`)).json()) as {project: string};
    assert.equal(r.project, B);
  });
});

test("Claude: the job's credential goes in, the token never goes out, for each of the three", async () => {
  for (const [credential, check] of [
    [service, (h: http.IncomingHttpHeaders) => assert.equal(h['x-api-key'], 'sk-ant-del-servicio')],
    [own, (h: http.IncomingHttpHeaders) => assert.equal(h['x-api-key'], 'sk-ant-de-ana')],
    [subscription, (h: http.IncomingHttpHeaders) => {
      assert.equal(h.authorization, 'Bearer oat-del-interno');
      assert.equal(h['x-api-key'], undefined);
      assert.equal(h['anthropic-beta'], 'fine-grained-tool-streaming-2025-05-14,oauth-2025-04-20', 'its own betas, and the one for a subscription');
    }],
  ] as const) {
    seen = [];
    await during(job(`j-${credential.kind}`), {}, credential, async (token) => {
      const r = await post(`/j/${token}/anthropic/v1/messages?beta=true`, {model: 'claude-haiku-5-5', max_tokens: 10, messages: [{role: 'user', content: 'hola'}]}, {'x-api-key': token, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'fine-grained-tool-streaming-2025-05-14'});
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as {content: {text: string}[]}).content[0].text, 'ok');
      const [s] = seen;
      assert.equal(s.url, '/v1/messages?beta=true');
      assert.equal(s.headers['anthropic-version'], '2023-06-01');
      check(s.headers);
      assert.ok(!JSON.stringify(s.headers).includes(token), 'the token stays at the gate');
    });
  }
});

test("Claude: each answer's tokens are metered at the gate, from a stream too; failures and counts aren't", async () => {
  seen = [];
  const s = await during(job('j-tokens'), {}, service, async (token, s) => {
    const r = await post(`/j/${token}/anthropic/v1/messages`, {model: 'claude-sonnet-5-5', stream: true, max_tokens: 100, messages: []}, {'x-api-key': token});
    assert.equal(r.headers.get('content-type'), 'text/event-stream');
    assert.equal(await r.text(), SSE, 'the stream reaches the container as it came');
    await post(`/j/${token}/anthropic/v1/messages`, {model: 'claude-haiku-5-5', max_tokens: 10, messages: []});
    await post(`/j/${token}/anthropic/v1/messages`, {model: 'claude-haiku-5-5', messages: []}, {'x-fail': '1'});
    await post(`/j/${token}/anthropic/v1/messages/count_tokens`, {model: 'claude-haiku-5-5', messages: []});
    assert.equal((await post(`/j/${token}/anthropic/v1/messages`, {model: 'claude-opus-5-5', messages: []})).status, 403, 'a model its plan lacks');
    assert.equal((await post(`/j/${token}/anthropic/v1/messages/batches`, {requests: []})).status, 403, 'nothing that spends outside an answer');
    assert.equal((await call(`/j/${token}/anthropic/v1/files`)).status, 403);
    return s;
  });
  assert.equal(seen.length, 4, 'the refused ones never left');
  assert.deepEqual(usage(s).sort((a, b) => String(a.model).localeCompare(String(b.model))), [
    {kind: 'agent_tokens', model: 'claude-haiku-5-5', input: 30, output: 5, cacheRead: 0, cacheWrite: 0, credential: 'service'},
    {kind: 'agent_tokens', model: 'claude-sonnet-5-5', input: 1200, output: 87, cacheRead: 3000, cacheWrite: 500, credential: 'service'},
  ]);
});

test('ElevenLabs: its owner key, else the service; the characters are counted at the gate', async () => {
  seen = [];
  const text = 'Hola, ¿qué tal? 👋';
  const voice = (token: string, headers: Record<string, string> = {}) => post(`/j/${token}/elevenlabs/v1/text-to-speech/voz1/with-timestamps?output_format=mp3_44100_192`, {text, model_id: 'eleven_v4'}, {'xi-api-key': token, ...headers});
  const mine = await during(job('j-voz'), {ELEVENLABS_API_KEY: 'xi-de-ana'}, own, async (token, s) => {
    assert.equal((await voice(token)).status, 200);
    assert.equal((await voice(token, {'x-fail': '1'})).status, 529, "a failure isn't charged");
    assert.equal((await call(`/j/${token}/elevenlabs/v1/user`)).status, 403, 'nothing about the account behind the key');
    return s;
  });
  assert.equal(seen[0].headers['xi-api-key'], 'xi-de-ana');
  assert.equal(seen[0].url, '/v1/text-to-speech/voz1/with-timestamps?output_format=mp3_44100_192');
  assert.deepEqual(usage(mine), [{kind: 'tts_chars', amount: 17, provider: 'elevenlabs', credential: 'own_key'}], 'characters, as ElevenLabs counts them');
  seen = [];
  const svc = await during(job('j-voz-svc'), {}, own, async (token, s) => (await voice(token), s));
  assert.equal(seen[0].headers['xi-api-key'], 'xi-del-servicio');
  assert.deepEqual(usage(svc), [{kind: 'tts_chars', amount: 17, provider: 'elevenlabs', credential: 'service'}]);
});

test("an image source gets its owner's key where it takes it; without one, the gate says which", async () => {
  seen = [];
  await during(job('j-img'), {PIXABAY_API_KEY: 'px-de-ana'}, own, async (token) => {
    assert.equal((await call(`/j/${token}/pixabay/api/?key=${token}&q=papel`)).status, 200);
    const r = await call(`/j/${token}/pexels/v1/search?query=papel`);
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as {error: string}).error, /PEXELS_API_KEY/);
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/?key=px-de-ana&q=papel');
});

test("what a job's work leaves going is waited for before it ends", async () => {
  let release!: () => void;
  const order: string[] = [];
  await isolation.runIsolated(job('j-fondo'), A, {}, async () => {
    const s = isolation.currentJob()!;
    isolation.hold(new Promise<void>((r) => (release = r)).then(() => void order.push('fondo')));
    setTimeout(() => release(), 30);
    await isolation.settled(s);
    order.push('fin');
  });
  assert.deepEqual(order, ['fondo', 'fin']);
});
