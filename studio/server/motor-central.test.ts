// The central motor (the cloud's docs/motor-central.md §2–§3): one motor serving every user of the web with the motor
// credential, each project in its owner's folder, each job with its owner's keys and nobody else's. A temp workspace
// and the fake cloud on a local port.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fakeCloud, type FakeProject} from './sync-fake-cloud.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-central-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
process.env.REEL_STUDIO_MOTOR = '1';
process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';
process.env.ELEVENLABS_API_KEY = 'sk-del-motor'; // what this computer has must never reach a job

const fake = fakeCloud();
process.env.REEL_STUDIO_CLOUD_URL = await fake.listen();
after(() => fake.close());

const workspace = await import('./workspace.ts');
const cloud = await import('./cloud.ts');
const settings = await import('./settings.ts');
const isolation = await import('./isolation.ts');
const motorJobs = await import('./motor-jobs.ts');
const syncQueue = await import('./sync-queue.ts');
after(() => syncQueue.stopSync()); // the watchers the projects that came started
const {CENTRAL_DEVICE} = await import('../shared/docs/jobs.ts');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function made(name: string, ideas: string) {
  const p: FakeProject = fake.addProject(randomUUID(), name.toLowerCase(), name);
  Object.assign(p, {origin: 'web', primaryDeviceId: CENTRAL_DEVICE, rev: 1});
  p.entries.set('ideas.json', {path: 'ideas.json', rev: 1, sha256: sha(ideas), size: ideas.length, mtime: Date.now(), deleted: false, storage: 'doc', content: ideas});
  return p;
}
const ana = made('Ana', '{"lists":[{"id":"a","title":"De Ana","cards":[]}]}');
const beto = made('Beto', '{"lists":[{"id":"b","title":"De Beto","cards":[]}]}');
const finished = () => fake.log.filter((r) => /\/finish$/.test(r.url));

test('with a token, the motor is the central one: the central device, with no one signed in', () => {
  assert.equal(workspace.CENTRAL, true);
  assert.equal(cloud.signedIn(), true);
  assert.equal(cloud.deviceId(), CENTRAL_DEVICE);
  assert.deepEqual(workspace.listProjects(), [], 'no project until a job brings one');
});

test("each user's job brings its project into that user's folder, and calls with the motor credential", async () => {
  fake.ctl.keys = {j1: {ELEVENLABS_API_KEY: 'sk-de-ana'}, j2: {ELEVENLABS_API_KEY: 'sk-de-beto'}};
  // Stopping a run that isn't going: it ends with that reason, after its project came and its keys were asked for.
  await motorJobs.runJob({id: 'j1', projectId: ana.id, ownerId: 7, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
  await motorJobs.runJob({id: 'j2', projectId: beto.id, ownerId: 9, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});

  const anaDir = path.join(root, 'users', '7', 'projects', ana.id);
  const betoDir = path.join(root, 'users', '9', 'projects', beto.id);
  assert.match(fs.readFileSync(path.join(anaDir, 'ideas.json'), 'utf8'), /De Ana/);
  assert.match(fs.readFileSync(path.join(betoDir, 'ideas.json'), 'utf8'), /De Beto/);
  assert.equal(fs.existsSync(path.join(root, 'projects')), false, 'nothing in the single-user layout');
  assert.deepEqual(workspace.listProjects().map((p) => [p.id, p.name]).sort(), [[ana.id, 'Ana'], [beto.id, 'Beto']].sort());
  assert.equal(workspace.projectDir(ana.id), anaDir);
  assert.equal(workspace.userRoot(beto.id), path.join(root, 'users', '9'), "his own styles go in his folder");

  assert.deepEqual(finished().map((r) => [r.url, r.body?.status, (r.body?.result as {error?: string})?.error]), [
    ['/api/motor/jobs/j1/finish', 'error', 'ya no está en marcha'],
    ['/api/motor/jobs/j2/finish', 'error', 'ya no está en marcha'],
  ]);
  assert.ok(fake.log.some((r) => r.url === '/api/motor/jobs/j1/keys') && fake.log.some((r) => r.url === '/api/motor/jobs/j2/keys'), 'each job asks for its own keys');
  assert.ok(fake.log.some((r) => r.url === `/api/studio/shared-project?project=${ana.id}`), "her styles: the account's, of that project's owner");
  assert.ok(fake.log.every((r) => r.auth === 'Bearer credencial-del-motor'), 'always the motor credential, never a session');
  assert.equal(fs.existsSync(path.join(root, '.env')), false, 'no key written to the workspace');

  // A job of the same project again: it's here already, nothing is brought twice.
  const fetched = fake.log.filter((r) => r.url.endsWith('/sync/fetch')).length;
  await motorJobs.runJob({id: 'j3', projectId: ana.id, ownerId: 7, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
  assert.equal(fake.log.filter((r) => r.url.endsWith('/sync/fetch')).length, fetched);
  // One that says it's someone else's isn't run in hers.
  await motorJobs.runJob({id: 'j4', projectId: ana.id, ownerId: 9, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
  assert.match(String((finished().at(-1)?.body?.result as {error?: string}).error), /otro dueño/);
});

test("a job's keys are its owner's, reachable only from inside it and the processes it starts", async () => {
  const job = (id: string) => ({id, projectId: ana.id, type: 'automation.stop' as const, params: {}});
  assert.equal(settings.getKey('ELEVENLABS_API_KEY'), null, "outside a job there's none, not even this computer's");
  const seen: (string | null)[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const a = isolation.runIsolated(job('a'), ana.id, {ELEVENLABS_API_KEY: 'sk-de-ana', ANTHROPIC_API_KEY: 'no-va'}, async () => {
    await gate; // Beto's job runs meanwhile
    seen.push(settings.getKey('ELEVENLABS_API_KEY'));
    return isolation.jobEnv({REEL_STUDIO_PROJECT_ID: ana.id});
  });
  const b = isolation.runIsolated(job('b'), beto.id, {ELEVENLABS_API_KEY: 'sk-de-beto'}, async () => {
    seen.push(settings.getKey('ELEVENLABS_API_KEY'));
    release();
  });
  const [env] = await Promise.all([a, b]);
  assert.deepEqual(seen, ['sk-de-beto', 'sk-de-ana']);
  assert.equal(env.ELEVENLABS_API_KEY, 'sk-de-ana', 'its process gets them');
  assert.equal(env.REEL_STUDIO_CENTRAL, '1', "and tools/keys.py won't look in the workspace's .env");
  assert.equal(env.ANTHROPIC_API_KEY, undefined, 'only the keys the app knows');
  assert.equal(isolation.jobEnv().ELEVENLABS_API_KEY, undefined, "a process started outside a job: not even this computer's");
  await assert.rejects(settings.setKey('ELEVENLABS_API_KEY', 'sk-nueva-1234567890'), /no guarda claves/);
});

test('a project with no job in KEEP_DAYS leaves the disk; a recent one stays', () => {
  const used = (id: string) => path.join(workspace.projectDir(id), '.reel-studio', 'motor-used.json');
  fs.writeFileSync(used(beto.id), JSON.stringify({at: Date.now() - (workspace.KEEP_DAYS + 1) * 86_400_000}));
  const betoDir = workspace.projectDir(beto.id);
  assert.deepEqual(motorJobs.sweepIdle(), [beto.id]);
  assert.equal(fs.existsSync(betoDir), false);
  assert.deepEqual(workspace.listProjects().map((p) => p.id), [ana.id]);
  assert.equal(cloud.localProjectOf(beto.id), null, 'its next job brings it again');
});
