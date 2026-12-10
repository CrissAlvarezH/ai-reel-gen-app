// Jobs in containers (the cloud's docs/motor-central.md §3, isolation.ts): what docker run gets for each process that
// runs the agent's or the user's code on the central motor — its project read-write and the shared files read-only at
// the same paths, nothing of other users or of this computer, never a real key (its job's gate instead: gate.ts),
// names only in the arguments and values in the environment, limits by class, its own network — and that the container
// goes when its process ends or runs out of time. A fake docker that records each call; isolation-docker.test.ts runs the real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'reel-isolation-')));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
const calls = path.join(root, '.calls');
fs.mkdirSync(calls);
const fakeDocker = path.join(root, '.docker.sh');
// Each call: its arguments and environment in a file; `run` answers with what it reads (the turn's prompt).
fs.writeFileSync(fakeDocker, `#!/bin/sh\nf=$(mktemp "${calls}/call.XXXXXX")\nprintf '%s\\n' "$@" > "$f.args"\nenv > "$f.env"\nif [ "$1" = run ]; then cat; fi\n`, {mode: 0o755});

process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
process.env.REEL_STUDIO_MOTOR = '1';
process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
process.env.ELEVENLABS_API_KEY = 'sk-del-motor'; // this computer's: never in a job's container
process.env.REEL_STUDIO_ISOLATION = 'docker';
process.env.REEL_STUDIO_DOCKER = fakeDocker;
process.env.REEL_STUDIO_RUNNER_IMAGE = 'runner:prueba';
process.env.REEL_STUDIO_RUNNER_AGENT = 'cpus=1.5,memory=3g';
process.env.REEL_STUDIO_RUNNER_RENDER = 'minutes=0.003'; // ~180 ms: the timeout test

const write = (p: string, s = '') => (fs.mkdirSync(path.dirname(p), {recursive: true}), fs.writeFileSync(p, s));
// What the central motor's workspace has: the app's shared files, secrets and indexes at the root, two users.
for (const f of ['CLAUDE.md', 'tools/tts.py', 'template/render.sh', 'styles/collage-semitono/style.json', '.claude/skills/reel-studio/SKILL.md', '.env', '.venv/bin/python', '.reel-studio/index.sqlite']) write(path.join(root, f), 'x');
write(path.join(root, 'users/7/styles/mio/style.json'), '{}');
write(path.join(root, 'users/9/projects/ajeno/project.json'), '{}');

const workspace = await import('./workspace.ts');
const isolation = await import('./isolation.ts');
const {claude, codex} = await import('./agent.ts');
await import('./motor-jobs.ts'); // where a job's tools write what they used (REEL_STUDIO_USAGE)
const GATE = {host: 'reel-gate', ip: 'host-gateway', port: 4999};
isolation.setGateAddress(GATE); // gate.ts, once open

const PROJECT = '11111111-2222-4333-8444-555555555555';
workspace.placeProject(PROJECT, 7);
const project = workspace.projectDir(PROJECT);
write(path.join(project, 'project.json'), '{"name":"Ana"}');
write(path.join(project, 'videos/uno/render.sh'), 'x');
const job = (id: string) => ({id, projectId: PROJECT, ownerId: 7, type: 'automation.run' as const, params: {}});

type Call = {args: string[]; env: Record<string, string>};
function recorded(): Call[] {
  return fs
    .readdirSync(calls)
    .filter((n) => n.endsWith('.args'))
    .map((n) => path.join(calls, n))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
    .map((f) => ({
      args: fs.readFileSync(f, 'utf8').replace(/\n$/, '').split('\n'),
      env: Object.fromEntries(fs.readFileSync(f.replace(/\.args$/, '.env'), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])),
    }));
}
function reset() {
  fs.rmSync(calls, {recursive: true, force: true});
  fs.mkdirSync(calls);
}
const flag = (args: string[], name: string) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
async function ended(p: import('node:child_process').ChildProcess) {
  let out = '';
  p.stdout?.on('data', (d) => (out += d));
  await new Promise((r) => p.on('close', r));
  for (let i = 0; i < 50 && !recorded().some((c) => c.args[0] === 'rm'); i++) await new Promise((r) => setTimeout(r, 20));
  return out;
}

test('the mode is docker or none, and the limits by class can be changed', () => {
  assert.equal(isolation.isolationMode(''), 'none', 'none by default: the desktop app');
  assert.equal(isolation.isolationMode('docker'), 'docker');
  assert.throws(() => isolation.isolationMode('dokcer'), /docker o none/, 'a typo never means no isolation quietly');
  const c = isolation.runnerConfig({REEL_STUDIO_RUNNER_AGENT: 'cpus=1,minutes=5'});
  assert.deepEqual(c.limits.agent, {cpus: 1, memory: '4g', minutes: 5});
  assert.deepEqual(c.limits.render, isolation.DEFAULT_LIMITS.render);
  assert.equal(c.image, 'reel-studio-runner:latest');
  assert.equal(c.network, 'reel-studio-jobs');
  assert.throws(() => isolation.parseLimits('memoria=4g', isolation.DEFAULT_LIMITS.agent), /límite no válido/);
});

test("a job's container sees its project read-write and the shared files read-only, nothing else", () => {
  const mounts = isolation.mountsFor(root, project, workspace.userRoot(PROJECT));
  const ro = mounts.filter((m) => m.readonly).map((m) => path.relative(root, m.src));
  assert.deepEqual(ro.sort(), ['.claude', 'CLAUDE.md', 'styles', 'template', 'tools', 'users/7/styles'].sort());
  assert.deepEqual(mounts.filter((m) => !m.readonly).map((m) => m.src), [project]);
  assert.ok(mounts.every((m) => m.src === m.dst), 'at the same paths as here');
  for (const hidden of ['.env', '.venv', '.reel-studio', 'users', 'users/9']) assert.ok(!mounts.some((m) => path.relative(root, m.src) === hidden), `${hidden} isn't there`);
});

test('docker run: limits, its own network, no root powers, and the keys only by name', () => {
  const args = isolation.dockerArgs({
    name: 'reel-agent-j1-abcd',
    image: 'runner:prueba',
    network: 'red-trabajos',
    limits: {cpus: 2, memory: '4g', minutes: 30},
    mounts: [{src: '/w/tools', dst: '/w/tools', readonly: true}, {src: '/w/users/7/projects/a,b', dst: '/w/users/7/projects/a,b', readonly: false}],
    cwd: '/w',
    env: ['ELEVENLABS_API_KEY', 'HOME'],
    labels: {'reel-studio.runner': 'agent'},
    command: ['claude', '-p'],
  });
  assert.deepEqual(args.slice(0, 4), ['run', '--rm', '-i', '--init']);
  assert.deepEqual(flag(args, '--network'), ['red-trabajos']);
  assert.deepEqual(flag(args, '--cpus'), ['2']);
  assert.deepEqual(flag(args, '--memory'), ['4g']);
  assert.deepEqual(flag(args, '--memory-swap'), ['4g'], 'no swap past the memory');
  assert.ok(flag(args, '--pids-limit').length);
  assert.deepEqual(flag(args, '--cap-drop'), ['ALL']);
  assert.deepEqual(flag(args, '--cap-add').sort(), ['NET_ADMIN', 'SETGID', 'SETPCAP', 'SETUID'], 'only what the entrypoint needs before dropping them');
  assert.deepEqual(flag(args, '--security-opt'), ['no-new-privileges']);
  assert.deepEqual(flag(args, '--mount'), ['type=bind,src=/w/tools,dst=/w/tools,readonly', 'type=bind,"src=/w/users/7/projects/a,b","dst=/w/users/7/projects/a,b"']);
  assert.deepEqual(flag(args, '--env'), ['ELEVENLABS_API_KEY', 'HOME'], 'names only: the values never show in ps');
  assert.deepEqual(flag(args, '--workdir'), ['/w']);
  assert.deepEqual(args.slice(-3), ['runner:prueba', 'claude', '-p']);
  assert.ok(!args.includes('--privileged') && !args.some((a) => a.startsWith('--network=host')));
});

test("an agent's turn in a job runs in its container, with its gate instead of any key", async () => {
  reset();
  const credential = {kind: 'own_key' as const, env: {ANTHROPIC_API_KEY: 'sk-ant-de-ana'}, models: []};
  const p = await isolation.runIsolated(
    job('j-agente'),
    PROJECT,
    {ELEVENLABS_API_KEY: 'sk-de-ana'},
    () => claude.turn({prompt: 'hola', systemPrompt: 'eres el agente', resume: null, cwd: root, env: {REEL_STUDIO_PROJECT: project, REEL_STUDIO_PROJECT_ID: PROJECT}}),
    credential,
  );
  assert.equal(await ended(p), 'hola', 'the prompt goes in by stdin');
  const [run, rm] = recorded();
  const at = run.args.indexOf('runner:prueba');
  assert.equal(run.args[0], 'run');
  assert.equal(run.args[at + 1], 'claude', "the image's claude, not this computer's path");
  assert.ok(run.args.slice(at).includes('--append-system-prompt'));
  assert.deepEqual(flag(run.args, '--workdir'), [root]);
  assert.deepEqual(flag(run.args, '--cpus'), ['1.5']);
  assert.deepEqual(flag(run.args, '--memory'), ['3g']);
  assert.equal(flag(run.args, '--label').find((l) => l.startsWith('reel-studio.job=')), 'reel-studio.job=j-agente');
  assert.ok(flag(run.args, '--mount').some((m) => m === `type=bind,src=${project},dst=${project}`));

  const names = flag(run.args, '--env');
  const values = Object.values(run.env).join('\n');
  assert.ok(!values.includes('sk-de-ana') && !values.includes('sk-ant-de-ana'), "neither its owner's keys nor its Claude credential go in");
  const base = run.env.REEL_STUDIO_GATE;
  const token = run.env.ANTHROPIC_API_KEY;
  assert.ok(token.length >= 32 && base === `http://reel-gate:4999/j/${token}`, 'its gate, with its token');
  assert.equal(run.env.ANTHROPIC_BASE_URL, `${base}/anthropic`, 'its Claude goes through the gate');
  assert.equal(run.env.REEL_STUDIO_URL, base, "its tools and curl reach this motor's API only by the gate");
  assert.equal(run.env.REEL_STUDIO_GATE_KEYS, 'ELEVENLABS_API_KEY', 'the names of the keys the gate has for it');
  assert.equal(run.env.REEL_RUNNER_GATE_PORT, '4999', 'the one port its firewall leaves open');
  assert.deepEqual(flag(run.args, '--add-host'), ['reel-gate:host-gateway']);
  assert.ok(names.includes('ANTHROPIC_BASE_URL') && !run.args.some((a) => a.includes(token)), 'never in the arguments');
  assert.equal(run.env.REEL_STUDIO_USAGE, undefined, 'the gate meters the voice: no file the agent could write');
  assert.equal(isolation.jobOfToken(token), null, 'the token is good only while its job runs');
  assert.ok(!names.includes('REEL_STUDIO_MOTOR_TOKEN') && !names.includes('PATH'), "nothing of this process's own environment");
  assert.ok(!Object.values(run.env).includes('sk-del-motor') && !Object.values(run.env).includes('credencial-del-motor'));
  assert.equal(run.env.REEL_STUDIO_CENTRAL, '1');
  assert.equal(run.env.REEL_STUDIO_PROJECT_ID, PROJECT);
  assert.ok(!names.includes('HOME') && run.env.HOME === os.homedir(), "docker's client keeps this computer's HOME (its context); the container's is the entrypoint's");
  assert.ok(run.env.CLAUDE_CONFIG_DIR.startsWith(path.join(project, '.reel-studio') + path.sep), 'its sessions stay with its project, so a conversation resumes');
  assert.ok(fs.existsSync(run.env.CLAUDE_CONFIG_DIR));
  assert.notEqual(run.env.REEL_RUNNER_UID, '0');

  const name = flag(run.args, '--name')[0];
  assert.match(name, /^reel-agent-j-agente-[0-9a-f]{8}$/);
  assert.deepEqual(rm?.args, ['rm', '-f', name], 'its container goes with it');
});

test('a central job with no gate open runs no container', async () => {
  isolation.setGateAddress(null);
  try {
    await assert.rejects(isolation.runIsolated(job('j-sin-puerta'), PROJECT, {}, () => isolation.spawnIsolated('render', 'bash', ['x'], {cwd: project})), /puerta/);
  } finally {
    isolation.setGateAddress(GATE);
  }
});

test('only Claude Code runs in a container', () => {
  assert.throws(() => codex.turn({prompt: 'x', systemPrompt: '', resume: null, cwd: root}), /Claude Code/);
});

test("a render that runs out of time loses its container; a folder out of the job's sight doesn't start", async () => {
  reset();
  const p = await isolation.runIsolated(job('j-render'), PROJECT, {}, () => isolation.spawnIsolated('render', 'bash', ['render.sh'], {cwd: path.join(project, 'videos/uno')}));
  for (let i = 0; i < 100 && !recorded().some((c) => c.args[0] === 'rm'); i++) await new Promise((r) => setTimeout(r, 20));
  const name = flag(recorded()[0].args, '--name')[0];
  assert.ok(recorded().some((c) => c.args.join(' ') === `rm -f ${name}`), 'removed at its time, while it still ran');
  p.stdin.end();
  await ended(p);

  await assert.rejects(
    isolation.runIsolated(job('j-fuera'), PROJECT, {}, () => isolation.spawnIsolated('render', 'bash', ['x'], {cwd: path.join(root, 'users/9/projects/ajeno')})),
    /no está a la vista/,
  );
});

test("on the central motor, no process it starts gets its credential, isolated or not", () => {
  assert.equal(isolation.jobEnv().REEL_STUDIO_MOTOR_TOKEN, undefined);
  assert.equal(isolation.jobEnv().ELEVENLABS_API_KEY, undefined);
});

test("a link the job left pointing out of its project is gone when its process ends; one inside it stays", async () => {
  reset();
  const video = path.join(project, 'videos/uno');
  fs.symlinkSync(path.join(root, '.env'), path.join(video, 'notas.md'));
  fs.symlinkSync('../../../../../../.env', path.join(video, 'relativo.md'));
  fs.symlinkSync('render.sh', path.join(video, 'propio.sh'));
  fs.mkdirSync(path.join(video, 'node_modules'), {recursive: true});
  fs.symlinkSync('/opt/remotion', path.join(video, 'node_modules/.remotion'));
  const p = await isolation.runIsolated(job('j-enlaces'), PROJECT, {}, () => isolation.spawnIsolated('render', 'bash', ['render.sh'], {cwd: video}));
  p.stdin.end();
  await ended(p);
  const there = (n: string) => !!fs.lstatSync(path.join(video, n), {throwIfNoEntry: false});
  assert.equal(there('notas.md'), false);
  assert.equal(there('relativo.md'), false);
  assert.equal(there('propio.sh'), true);
  assert.equal(there('node_modules/.remotion'), true, "node_modules is the job's own business");
});
