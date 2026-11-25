// An automation's agent that couldn't even start (spawn EBADF: the studio out of descriptors) is tried again a couple of
// times, since nothing ran; then the run fails saying why. Stopping it while it waits stops it. Temp workspace, with a
// stand-in CLI.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-auto-retry-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
fs.mkdirSync(path.join(root, 'projects/p'), {recursive: true});
fs.writeFileSync(path.join(root, 'projects/p/project.json'), JSON.stringify({name: 'p', created: 1}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end && !fn()) await sleep(20);
  return fn();
}

// Each turn: the next of these outcomes ('fail' throws as spawn would, 'ok' is a turn that says "hecho").
let plan: ('fail' | 'ok')[] = [];
let turns = 0;
async function standIn() {
  const {claude, AgentStartError} = await import('./agent.ts');
  const lines = [{type: 'system', subtype: 'init', session_id: 's1'}, {type: 'assistant', message: {content: [{type: 'text', text: 'hecho'}]}}, {type: 'result', is_error: false, result: 'hecho'}];
  claude.turn = () => {
    turns++;
    if (plan.shift() === 'fail') throw new AgentStartError('claude', Object.assign(new Error('spawn EBADF'), {code: 'EBADF', syscall: 'spawn'}));
    return spawn(process.execPath, ['-e', `console.log(${JSON.stringify(lines.map((l) => JSON.stringify(l)).join('\n'))})`], {stdio: 'pipe'});
  };
}

async function setup() {
  const ws = await import('./workspace.ts');
  const auto = await import('./automations.ts');
  await standIn();
  ws.openProject('p');
  fs.mkdirSync(ws.DATA, {recursive: true});
  auto.timing.startRetries = [60, 60];
  const file = path.join(ws.projectDir('p'), 'automations.json');
  const runs = () => JSON.parse(fs.readFileSync(file, 'utf8')).runs as {id: string; state: string; error?: string; steps: {state: string; chat: string | null; summary?: string}[]}[];
  const make = (name: string) => {
    auto.add({name, cron: '0 2 * * *', enabled: false, steps: [{type: 'agent', prompt: 'programa tres publicaciones'}]});
    return auto.view().automations.find((a) => a.name === name)!.id;
  };
  return {auto, runs, make};
}

test('an agent that could not start is tried again, in a new conversation, and the run goes on', async () => {
  const {auto, runs, make} = await setup();
  const id = make('reintenta');
  plan = ['fail', 'ok'];
  turns = 0;
  auto.runNow(id);
  // Waiting for its second try: still running, and the step says why and when.
  const first = runs().at(-1)!;
  assert.equal(first.state, 'running');
  assert.match(first.steps[0].summary ?? '', /No se pudo iniciar claude \(spawn EBADF: el estudio tiene .* archivos abiertos.*\)\. Lo intento otra vez .*\(1 de 2\)/);
  const failedChat = first.steps[0].chat;
  assert.ok(await until(() => runs().at(-1)!.state === 'done'), JSON.stringify(runs().at(-1)));
  const r = runs().at(-1)!;
  assert.equal(turns, 2, 'one failed start, one turn that ran');
  assert.equal(r.steps[0].state, 'done');
  assert.notEqual(r.steps[0].chat, failedChat, 'the second try has its own conversation');
});

test('after its retries the run fails with the reason; stopping it while it waits stops it', async () => {
  const {auto, runs, make} = await setup();
  const id = make('sin recursos');
  plan = ['fail', 'fail', 'fail'];
  turns = 0;
  auto.runNow(id);
  assert.ok(await until(() => runs().at(-1)!.state === 'error'), JSON.stringify(runs().at(-1)));
  const r = runs().at(-1)!;
  assert.equal(turns, 3);
  assert.match(r.error ?? '', /Falló el paso 1: No se pudo iniciar claude \(spawn EBADF: el estudio tiene/);

  const id2 = make('detenida');
  plan = ['fail', 'ok'];
  turns = 0;
  auto.runNow(id2);
  const run = runs().at(-1)!;
  auto.stop(run.id);
  const stopped = runs().find((x) => x.id === run.id)!;
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.steps[0].state, 'stopped');
  await sleep(200);
  assert.equal(turns, 1, 'no second try after stopping');
});

test("a retry waiting when another workspace opens never runs there, even in a project with the same id", async () => {
  const {auto, runs, make} = await setup();
  const ws = await import('./workspace.ts');
  auto.timing.startRetries = [150];
  const id = make('otra carpeta');
  plan = ['fail', 'ok'];
  turns = 0;
  auto.runNow(id);
  const run = runs().at(-1)!;
  assert.equal(run.state, 'running');
  const firstFile = path.join(ws.projectDir('p'), 'automations.json');

  // Another workspace with its own project "p".
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-auto-retry-b-'));
  process.on('exit', () => fs.rmSync(other, {recursive: true, force: true}));
  fs.mkdirSync(path.join(other, 'projects/p'), {recursive: true});
  fs.writeFileSync(path.join(other, 'projects/p/project.json'), JSON.stringify({name: 'p', created: 1}));
  ws.setWorkspace(other);
  ws.openProject('p');
  await sleep(500);

  assert.equal(turns, 1, 'the retry never ran');
  const there = JSON.parse(fs.readFileSync(firstFile, 'utf8')).runs.find((r: {id: string}) => r.id === run.id);
  assert.equal(there.state, 'stopped');
  assert.equal(there.steps[0].state, 'stopped');
  assert.match(there.steps[0].summary, /Se abrió otra carpeta de trabajo/);
  assert.ok(!fs.existsSync(path.join(other, 'projects/p/automations.json')), 'nothing written in the new workspace');
  assert.ok(!fs.existsSync(path.join(other, 'projects/p/automation-memory')), "nor in its project's automation memory");
  assert.equal(auto.runningIn('p'), false);
});
