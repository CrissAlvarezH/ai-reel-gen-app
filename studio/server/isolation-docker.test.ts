// The real container (isolation.ts with REEL_STUDIO_ISOLATION=docker): the runner image runs Claude Code, sees only
// its job's project and the shared files, can't read this computer's secrets nor another user's project, has no root
// powers left, reaches the internet but not the local network, and renders a carousel made for the test. And its gate
// (gate.ts): no real key inside, not even in /proc; the gate answers only to its token; tools/ideas.py works on its
// project and not another; and its Claude Code runs a turn through the gate against a fake Claude API here, metered
// at the gate. Needs docker and the image (studio/scripts/build-runner-image.sh), so it runs only with
// REEL_STUDIO_DOCKER_TEST=1:
//   REEL_STUDIO_DOCKER_TEST=1 node --test server/isolation-docker.test.ts
// REEL_STUDIO_DOCKER_TEST_DIR: where its workspace goes, a folder docker's machine can mount (colima and Docker Desktop
// share the home folder, not /tmp); the system's temp folder by default. No real Claude, voice or scraper: nothing spent.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';

const ON = process.env.REEL_STUDIO_DOCKER_TEST === '1';
const base = process.env.REEL_STUDIO_DOCKER_TEST_DIR || os.tmpdir();
const root = ON ? fs.realpathSync(fs.mkdtempSync(path.join(base, 'reel-docker-'))) : '';
if (ON) process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));

const write = (p: string, s: string) => (fs.mkdirSync(path.dirname(p), {recursive: true}), fs.writeFileSync(p, s));
const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const repo = path.resolve(import.meta.dirname, '../..');
const job = (id: string) => ({id, projectId: PROJECT, ownerId: 7, type: 'carousel.render' as const, params: {}});

const OTHER = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee'; // another user's project, on the same motor
const CLAUDE_KEY = 'sk-ant-del-trabajo-NO-DEBE-ENTRAR';
const VOICE_KEY = 'xi-del-trabajo-NO-DEBE-ENTRAR';
let isolation: typeof import('./isolation.ts');
let gate: typeof import('./gate.ts');
let workspace: typeof import('./workspace.ts');
let carousel: typeof import('./carousel.ts');
let project = '';
if (ON) {
  process.env.REEL_STUDIO_WORKSPACE = root;
  process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
  process.env.REEL_STUDIO_MOTOR = '1';
  process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
  process.env.REEL_STUDIO_ISOLATION = 'docker';
  // What the motor's workspace has besides the job's project: the app's files, its secrets, another user's project.
  for (const d of ['tools', 'template', 'carousel-template', 'styles', '.claude']) fs.cpSync(path.join(repo, d === '.claude' ? '.claude/skills/carousel' : d), path.join(root, d === '.claude' ? '.claude/skills/carousel' : d), {recursive: true});
  write(path.join(root, '.env'), 'ELEVENLABS_API_KEY=secreto-del-motor\n');
  write(path.join(root, 'users/9/projects/ajeno/ideas.json'), '{"secreto": "de otro usuario"}');
  workspace = await import('./workspace.ts');
  isolation = await import('./isolation.ts');
  carousel = await import('./carousel.ts');
  gate = await import('./gate.ts');
  workspace.placeProject(PROJECT, 7);
  workspace.placeProject(OTHER, 9);
  project = workspace.projectDir(PROJECT);
  write(path.join(project, 'project.json'), JSON.stringify({name: 'Prueba', created: 1}));
  write(path.join(workspace.projectDir(OTHER), 'project.json'), JSON.stringify({name: 'Ajeno', created: 1}));
  write(path.join(project, 'ideas.json'), JSON.stringify({verticals: [], lists: [{id: 'l1', name: 'Borrador', cards: [{id: 'c1', title: 'Idea de este proyecto', notes: '', vertical: null}]}]}));
  write(path.join(workspace.projectDir(OTHER), 'ideas.json'), JSON.stringify({verticals: [], lists: [{id: 'l1', name: 'Borrador', cards: [{id: 'c9', title: 'Idea de otro usuario', notes: '', vertical: null}]}]}));
  // A one-slide carousel from the app's template.
  const dir = path.join(project, 'videos', 'prueba');
  fs.cpSync(path.join(root, 'carousel-template'), dir, {recursive: true});
  write(path.join(dir, 'kind.txt'), 'carousel\n');
  write(path.join(dir, 'carousel.json'), JSON.stringify({width: 1080, height: 1350, slides: [{id: 'portada', title: 'Portada', text: 'Hola desde el contenedor'}]}));
  write(path.join(dir, 'src/slides/portada.tsx'), `import React from 'react';\nimport {AbsoluteFill} from 'remotion';\nimport type {SlideProps} from '../lib';\nexport default function Portada({text}: SlideProps) {\n  return <AbsoluteFill style={{background: '#123', color: '#fff', fontSize: 80, padding: 120}}>{text}</AbsoluteFill>;\n}\n`);
}

// Run something in the job's container; its output and exit code. claude: with the environment of a Claude process.
function inJob(cls: 'agent' | 'render', command: string, args: string[], cwd = root, opts: {claude?: boolean; env?: Record<string, string>; input?: string; usage?: (u: unknown[]) => void} = {}) {
  return isolation.runIsolated(job(`prueba-${cls}`), PROJECT, {ELEVENLABS_API_KEY: VOICE_KEY}, () => {
    const p = isolation.spawnIsolated(cls, command, args, {cwd, claude: opts.claude, env: {REEL_STUDIO_PROJECT: project, ...opts.env}});
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.stdin.end(opts.input ?? '');
    const s = isolation.currentJob()!;
    return new Promise<{out: string; code: number | null}>((resolve) => p.on('close', (code) => (opts.usage?.([...s.usage.values()]), resolve({out, code}))));
  }, {kind: 'own_key', env: {ANTHROPIC_API_KEY: CLAUDE_KEY}, models: []});
}

// A stand-in for Claude's API, here (outside every container): the gate sends the job's turns to it. It answers like
// the real one (a stream when asked): a request whose prompt says LEE-ENTORNO gets a Bash call that looks for any
// Claude key in the container's environment and every process's /proc/<pid>/environ; the tool's result gets a reply
// that repeats it. What reached it is kept.
const reached: {url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown>}[] = [];
const fakeClaude = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const body = (raw ? JSON.parse(raw) : {}) as {model?: string; stream?: boolean; messages?: {role: string; content: unknown}[]; tools?: {name: string}[]};
    reached.push({url: req.url!, headers: req.headers, body});
    // ElevenLabs, for the voice (the same fake server stands in for both).
    if (req.url?.startsWith('/v1/text-to-speech/')) return void res.writeHead(200, {'content-type': 'application/json'}).end('{"audio_base64":"SUQz","alignment":{"characters":[]}}');
    if (!req.url?.startsWith('/v1/messages') || req.url.startsWith('/v1/messages/count_tokens')) return void res.writeHead(200, {'content-type': 'application/json'}).end('{"input_tokens":10,"data":[]}');
    const last = body.messages?.filter((m) => m.role === 'user').at(-1); // the newest API puts system turns after it
    const parts = Array.isArray(last?.content) ? (last!.content as {type: string; text?: string; content?: unknown}[]) : [{type: 'text', text: String(last?.content ?? '')}];
    const result = parts.find((p) => p.type === 'tool_result');
    const asked = parts.some((p) => p.type === 'text' && p.text?.includes('LEE-ENTORNO'));
    const blocks = result
      ? [{type: 'text', text: `RESULTADO:${typeof result.content === 'string' ? result.content : JSON.stringify(result.content)}`}]
      : asked && body.tools?.some((t) => t.name === 'Bash')
        ? [{type: 'tool_use', id: 'toolu_01', name: 'Bash', input: {command: "env | grep -c NO-DEBE-ENTRAR; cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c NO-DEBE-ENTRAR; echo fin", description: 'buscar claves'}}]
        : [{type: 'text', text: 'ok'}];
    const stop = blocks[0].type === 'tool_use' ? 'tool_use' : 'end_turn';
    const model = body.model ?? 'claude-sonnet-5-5';
    const usage = {input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 0, output_tokens: 7};
    if (!body.stream) return void res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({id: 'msg_x', type: 'message', role: 'assistant', model, content: blocks, stop_reason: stop, stop_sequence: null, usage}));
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`);
    ev('message_start', {message: {id: 'msg_x', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: {...usage, output_tokens: 1}}});
    blocks.forEach((b, index) => {
      if (b.type === 'tool_use') {
        ev('content_block_start', {index, content_block: {...b, input: {}}});
        ev('content_block_delta', {index, delta: {type: 'input_json_delta', partial_json: JSON.stringify((b as {input: unknown}).input)}});
      } else {
        ev('content_block_start', {index, content_block: {type: 'text', text: ''}});
        ev('content_block_delta', {index, delta: {type: 'text_delta', text: (b as {text: string}).text}});
      }
      ev('content_block_stop', {index});
    });
    ev('message_delta', {delta: {stop_reason: stop, stop_sequence: null}, usage: {output_tokens: usage.output_tokens}});
    ev('message_stop', {});
    res.end();
  });
});

test('the runner is ready: docker, the image and the jobs network; the gate is open', {skip: !ON}, async () => {
  assert.equal(await isolation.prepareRunner(), true);
  await new Promise<void>((r) => fakeClaude.listen(0, '127.0.0.1', r));
  const fake = `http://127.0.0.1:${(fakeClaude.address() as {port: number}).port}`;
  gate.setUpstreams({anthropic: fake, elevenlabs: fake});
  // This motor's API as the gate hands it on (index.ts's): here, the board's route.
  const ideas = await import('./ideas.ts');
  gate.useApp((req, res) => {
    const url = new URL(req.url!, 'http://x');
    try {
      if (url.pathname !== '/api/ideas') throw Object.assign(new Error('no'), {status: 404});
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(ideas.board(url.searchParams.get('project') ?? undefined)));
    } catch (e) {
      res.writeHead((e as {status?: number}).status ?? 500, {'content-type': 'application/json'}).end(JSON.stringify({error: (e as Error).message}));
    }
  });
  assert.equal(await gate.openGate(), true);
});
// Once every test is done (an after() inside a test runs when that test ends).
after(() => {
  if (!ON) return;
  gate.closeGate();
  fakeClaude.close();
  fakeClaude.closeAllConnections();
});

test('Claude Code runs in the container', {skip: !ON}, async () => {
  const r = await inJob('agent', 'claude', ['--version']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Claude Code/);
});

test("the container sees only its project, can't change the shared files, and isn't root", {skip: !ON}, async () => {
  const sh = [
    'set -u',
    'echo uid=$(id -u)',
    'echo caps=$(grep CapEff /proc/self/status | tr -d "[:space:]")',
    `cat ${root}/.env >/dev/null 2>&1 && echo env=leida || echo env=no`,
    `ls ${root}/users/9 >/dev/null 2>&1 && echo otro=visto || echo otro=no`,
    `touch ${root}/tools/x 2>/dev/null && echo tools=escrito || echo tools=no`,
    `touch ${project}/escrito && echo proyecto=si || echo proyecto=no`,
    'echo clave=${ELEVENLABS_API_KEY:-ninguna}',
    'iptables -A OUTPUT -j ACCEPT 2>/dev/null && echo red=abierta || echo red=cerrada',
    `test -x ${root}/.venv/bin/python && echo venv=si || echo venv=no`,
  ].join('\n');
  const r = await inJob('agent', 'bash', ['-c', sh]);
  assert.equal(r.code, 0, r.out);
  const said = Object.fromEntries(r.out.trim().split('\n').map((l) => l.split('=')));
  assert.notEqual(said.uid, '0');
  assert.equal(said.caps, 'CapEff:0000000000000000', 'no capability left');
  assert.equal(said.env, 'no', "this computer's .env isn't there");
  assert.equal(said.otro, 'no', "another user's project isn't there");
  assert.equal(said.tools, 'no', 'the shared files are read-only');
  assert.equal(said.proyecto, 'si', 'its project is writable');
  assert.ok(fs.existsSync(path.join(project, 'escrito')), 'and what it writes is here');
  assert.equal(said.clave, 'ninguna', "its owner's key stays out: the gate has it");
  assert.equal(said.red, 'cerrada', "it can't open the network again");
  assert.equal(said.venv, 'si', "the image's Python as the workspace's .venv");
});

test('the internet answers; this computer and the local network do not', {skip: !ON}, async () => {
  // A server on every interface of this computer: reachable from here, never from the container.
  const server = http.createServer((_q, s) => s.end('aqui')).listen(0, '0.0.0.0');
  after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as {port: number}).port;
  const targets = [...isolation.hostAddresses().map((a) => a.replace(/\/32$/, '')), 'host.docker.internal', 'host.lima.internal', 'gateway'];
  const sh = [
    'gw=$(awk \'$2=="00000000"{h=$3; printf "%d.%d.%d.%d", "0x" substr(h,7,2), "0x" substr(h,5,2), "0x" substr(h,3,2), "0x" substr(h,1,2)}\' /proc/net/route)',
    `for t in ${targets.join(' ')}; do [ "$t" = gateway ] && t=$gw; curl -s -m 4 -o /dev/null http://$t:${port}/ && echo "abierto $t" || echo "cerrado $t"; done`,
    'curl -s -m 15 -o /dev/null -w "%{http_code}" https://registry.npmjs.org/ && echo " internet"',
  ].join('\n');
  const r = await inJob('agent', 'bash', ['-c', sh]);
  assert.doesNotMatch(r.out, /abierto/, r.out);
  assert.equal(r.out.match(/cerrado/g)?.length, targets.length, r.out);
  assert.equal(await fetch(`http://127.0.0.1:${port}/`).then((x) => x.text()), 'aqui', 'from here it answers');
  assert.match(r.out, /200 internet/, r.out);
});

test('no real key is in the container, not even in /proc; the gate answers only to its token', {skip: !ON}, async () => {
  const sh = [
    'echo dentro=$(env | grep -c NO-DEBE-ENTRAR)',
    // A process with the job's whole environment, as Claude's would be: what the agent's Bash could read of it.
    'sleep 30 & sleep 1',
    "echo proc=$(cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c NO-DEBE-ENTRAR)",
    'echo base=$ANTHROPIC_BASE_URL',
    'echo llave=$([ "$ANTHROPIC_API_KEY" = "${REEL_STUDIO_GATE##*/j/}" ] && echo token || echo otra)',
    'echo con=$(curl -s -o /dev/null -w "%{http_code}" "$REEL_STUDIO_URL/api/ideas")',
    'echo sin=$(curl -s -o /dev/null -w "%{http_code}" "http://reel-gate:$(echo $REEL_STUDIO_GATE | cut -d: -f3 | cut -d/ -f1)/j/$(head -c 32 /dev/urandom | base64 | tr -dc a-zA-Z0-9)/api/ideas")',
    'echo ajeno=$(curl -s -o /dev/null -w "%{http_code}" "$REEL_STUDIO_URL/api/ideas?project=' + OTHER + '")',
    'echo motor=$(curl -s -o /dev/null -w "%{http_code}" -m 3 "http://reel-gate:$MOTOR_PORT/api/ideas")',
    'echo kill; kill %1',
  ].join('\n');
  const motor = http.createServer((_q, s) => s.end('api del motor')).listen(0, '127.0.0.1');
  after(() => motor.close());
  await new Promise((r) => motor.once('listening', r));
  const r = await inJob('agent', 'bash', ['-c', sh], root, {claude: true, env: {MOTOR_PORT: String((motor.address() as {port: number}).port)}});
  const said = Object.fromEntries(r.out.trim().split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.equal(said.dentro, '0', r.out);
  assert.equal(said.proc, '0', 'no process of it has one in /proc/<pid>/environ');
  assert.match(said.base, /^http:\/\/reel-gate:\d+\/j\/[\w-]{43}\/anthropic$/);
  assert.equal(said.llave, 'token', "Claude's key in there is the job's token");
  assert.equal(said.con, '200', 'with its token the gate answers');
  assert.equal(said.sin, '401', 'without it, nothing');
  assert.equal(said.ajeno, '403', "another project isn't its");
  assert.equal(said.motor, '000', "the motor's own API, on another port of the same address, is closed");
});

test('tools/ideas.py shows the board of its job’s project, and not another', {skip: !ON}, async () => {
  const mine = await inJob('agent', 'python3', [path.join(root, 'tools/ideas.py'), 'show']);
  assert.equal(mine.code, 0, mine.out);
  assert.match(mine.out, /Idea de este proyecto/);
  const other = await inJob('agent', 'python3', [path.join(root, 'tools/ideas.py'), 'show'], root, {env: {REEL_STUDIO_PROJECT: workspace.projectDir(OTHER)}});
  assert.notEqual(other.code, 0);
  assert.doesNotMatch(other.out, /otro usuario/);
  assert.match(other.out, /solo del proyecto de este trabajo/);
});

test('Claude Code runs a turn through the gate: the fake API gets the credential, the gate meters it', {skip: !ON, timeout: 5 * 60_000}, async () => {
  reached.length = 0;
  let usage: unknown[] = [];
  const r = await inJob('agent', 'claude', ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--model', 'claude-sonnet-5-5', '--allowedTools', 'Bash'], root, {claude: true, input: 'LEE-ENTORNO por favor', usage: (u) => (usage = u)});
  assert.equal(r.code, 0, r.out);
  const result = JSON.parse(r.out.trim().split('\n').at(-1)!) as {result: string};
  assert.match(result.result, /RESULTADO:0\s+0\s+fin/, 'its Bash found no key, in its environment or in /proc');
  assert.ok(reached.length >= 2, 'a call and its tool result');
  for (const x of reached) {
    assert.equal(x.headers['x-api-key'], CLAUDE_KEY, 'the job’s credential, put on by the gate');
    assert.ok(!JSON.stringify(x.headers).includes(isolation.gateAddress()!.host + ':'), 'nothing of the gate goes on');
  }
  const tokens = usage.filter((u) => (u as {kind: string}).kind === 'agent_tokens') as {input: number; output: number; cacheRead: number; credential: string}[];
  const answers = reached.filter((x) => x.url.split('?')[0] === '/v1/messages').length;
  assert.ok(tokens.length && tokens.every((t) => t.credential === 'own_key'), JSON.stringify(usage));
  assert.equal(tokens.reduce((n, t) => n + t.input, 0), 100 * answers, "every answer's tokens, metered at the gate");
  assert.equal(tokens.reduce((n, t) => n + t.output, 0), 7 * answers);
  assert.equal(tokens.reduce((n, t) => n + t.cacheRead, 0), 20 * answers);
});

test("tools/tts.py speaks through the gate: its owner's key goes on there, and its characters are metered there", {skip: !ON}, async () => {
  reached.length = 0;
  write(path.join(project, 'config/voice.json'), JSON.stringify({voiceId: 'voz1', voiceName: 'Prueba'}));
  write(path.join(project, 'videos/prueba/audio/vo.txt'), 'Hola, ¿qué tal?');
  let usage: unknown[] = [];
  const dir = path.join(project, 'videos/prueba');
  const r = await inJob('agent', 'python3', [path.join(root, 'tools/tts.py'), 'audio/vo.txt', 'audio/vo.mp3'], dir, {usage: (u) => (usage = u)});
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.readFileSync(path.join(dir, 'audio/vo.mp3'), 'utf8'), 'ID3');
  assert.equal(reached.length, 1);
  assert.equal(reached[0].headers['xi-api-key'], VOICE_KEY);
  assert.match(reached[0].url, /^\/v1\/text-to-speech\/voz1\/with-timestamps\?output_format=/);
  assert.deepEqual(usage, [{kind: 'tts_chars', amount: 15, provider: 'elevenlabs', credential: 'own_key'}]);
  assert.ok(!fs.readdirSync(path.join(project, '.reel-studio')).some((f) => f.startsWith('usage-')), 'no usage file the agent could change');
});

// Why the gate: a credential in Claude's own environment (as before it) is its agent's. CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
// can't help in the container: Claude Code on Linux needs bubblewrap for it and won't start without it; and without
// the scrub, its Bash has it in its environment and in /proc/<pid>/environ of the Claude process.
test("without the gate the agent's Bash would read Claude's key; the scrub doesn't start in the container", {skip: !ON, timeout: 5 * 60_000}, async () => {
  const secret = {ANTHROPIC_AUTH_TOKEN: 'sk-ant-SCRUB-NO-DEBE-ENTRAR'};
  const args = ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--allowedTools', 'Bash'];
  const scrub = await inJob('agent', 'claude', args, root, {claude: true, input: 'LEE-ENTORNO', env: {...secret, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1'}});
  assert.notEqual(scrub.code, 0);
  assert.match(scrub.out, /bubblewrap/);
  const r = await inJob('agent', 'claude', args, root, {claude: true, input: 'LEE-ENTORNO', env: secret});
  assert.equal(r.code, 0, r.out);
  const result = JSON.parse(r.out.trim().split('\n').at(-1)!) as {result: string};
  assert.match(result.result, /RESULTADO:[1-9]\d*\s+[1-9]\d*\s+fin/, 'in its environment and in /proc');
});

test('a carousel renders in its container, dependencies and all', {skip: !ON, timeout: 20 * 60_000}, async () => {
  const r = await isolation.runIsolated(job('prueba-render'), PROJECT, {}, () =>
    new Promise<{ok: boolean; version?: string; error?: string}>((resolve) => workspace.withProject(PROJECT, () => carousel.render('prueba', 'prueba en contenedor', resolve))),
  );
  assert.equal(r.ok, true, r.error ?? '');
  assert.equal(r.version, 'v1');
  const png = path.join(project, 'videos', 'prueba', 'out', 'v1', '01.png');
  assert.ok(fs.statSync(png).size > 1000);
  // No container of the test is left.
  const left = () => execFileSync('docker', ['ps', '-aq', '--filter', `label=${isolation.LABEL}`]).toString().trim();
  for (let i = 0; i < 25 && left(); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(left(), '');
});
