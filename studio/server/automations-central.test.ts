// The central motor's schedules (the cloud's docs/motor-central.md §10, "Programaciones"): it keeps no clock of its own
// for automations or the automatic audit. Each minute it asks the account to queue what's due, telling it which scripts
// of its projects the automatic audit should see; the jobs that come back run a scheduled automation as "Programada"
// and audit only what's still due. A temp workspace and the fake cloud on a local port; nothing calls Claude.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fakeCloud, type FakeProject} from './sync-fake-cloud.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-schedule-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');
process.env.REEL_STUDIO_MOTOR = '1';
process.env.REEL_STUDIO_MOTOR_TOKEN = 'credencial-del-motor';

const fake = fakeCloud();
process.env.REEL_STUDIO_CLOUD_URL = await fake.listen();
after(() => fake.close());

const {claude} = await import('./agent.ts');
const asked: string[] = [];
// The reviewers and the merge answer at once, with nothing found.
claude.ask = async (prompt: string) => (asked.push(prompt), '{"claims": [], "summary": "Sin hallazgos.", "findings": []}');
const workspace = await import('./workspace.ts');
const motorJobs = await import('./motor-jobs.ts');
const factAudit = await import('./fact-audit.ts');
const syncQueue = await import('./sync-queue.ts');
after(() => syncQueue.stopSync());
const {CENTRAL_DEVICE} = await import('../shared/docs/jobs.ts');

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const OLD = Date.now() - 10 * 60_000;
function made(name: string, docs: Record<string, string>) {
  const p: FakeProject = fake.addProject(randomUUID(), name.toLowerCase(), name);
  Object.assign(p, {origin: 'web', primaryDeviceId: CENTRAL_DEVICE, rev: 1});
  for (const [file, content] of Object.entries(docs)) p.entries.set(file, {path: file, rev: 1, sha256: sha(content), size: content.length, mtime: OLD, deleted: false, storage: 'doc', content});
  return p;
}
const SCRIPT = 'El CDT paga el doce por ciento al año.';
const automation = {id: 'a1b2c3d4', name: 'Mi cuenta cada día', cron: '0 9 * * *', tz: 'America/Bogota', enabled: true, created: 1, steps: [{type: 'account', limit: 5}]};
const ana = made('Ana', {'fact-audit.json': JSON.stringify({settings: {auto: true}, reports: [], seen: {}}), 'automations.json': JSON.stringify({automations: [automation]})});
const beto = made('Beto', {'fact-audit.json': JSON.stringify({settings: {auto: false}, reports: [], seen: {}})});
const finished = () => fake.log.filter((r) => /\/finish$/.test(r.url));
fake.ctl.keys = Object.fromEntries(['j0', 'j00', 'j1', 'j2', 'j3', 'j4'].map((id) => [id, {}]));

// A job of each brings their projects here (as the first job of a project does), with a video whose script changed.
await motorJobs.runJob({id: 'j0', projectId: ana.id, ownerId: 7, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
await motorJobs.runJob({id: 'j00', projectId: beto.id, ownerId: 9, type: 'automation.stop', params: {run: 'abcd1234'}, rev: 1});
for (const p of [ana, beto]) {
  const dir = path.join(workspace.projectDir(p.id), 'videos', 'cdt', 'audio');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'vo.txt'), SCRIPT);
}

test('each minute it asks the account, with the scripts due for the automatic audit of the projects that have it on', async () => {
  const vo = path.join(workspace.projectDir(ana.id), 'videos', 'cdt', 'audio', 'vo.txt');
  await motorJobs.scheduleTick();
  let sent = fake.log.filter((r) => r.url === '/api/motor/schedule').at(-1)!;
  assert.equal(sent.auth, 'Bearer credencial-del-motor');
  assert.deepEqual(sent.body, {audits: []}, 'a script saved just now waits until it has been still a while');

  fs.utimesSync(vo, new Date(OLD), new Date(OLD));
  fs.utimesSync(path.join(workspace.projectDir(beto.id), 'videos', 'cdt', 'audio', 'vo.txt'), new Date(OLD), new Date(OLD));
  await motorJobs.scheduleTick();
  sent = fake.log.filter((r) => r.url === '/api/motor/schedule').at(-1)!;
  assert.deepEqual(sent.body, {audits: [{projectId: ana.id, due: [{slug: 'cdt', hash: sha1(SCRIPT)}]}]}, "Beto's has it off");
});

test("the account's audit.run with auto audits what's still due, once", async () => {
  await motorJobs.runJob({id: 'j1', projectId: ana.id, ownerId: 7, type: 'audit.run', params: {slugs: ['cdt'], auto: true}, rev: 1});
  assert.equal(finished().at(-1)?.body?.status, 'done', JSON.stringify(finished().at(-1)?.body));
  const store = JSON.parse(fs.readFileSync(path.join(workspace.projectDir(ana.id), 'fact-audit.json'), 'utf8'));
  assert.deepEqual(store.reports.map((r: {slug: string; trigger: string; status: string}) => [r.slug, r.trigger, r.status]), [['cdt', 'auto', 'done']]);
  assert.equal(store.seen.cdt, sha1(SCRIPT));
  assert.equal(asked.length, 4, 'three reviewers and the merge');
  assert.deepEqual(factAudit.autoDue(), [], 'nothing due any more');

  // The same job again (a retry, or one queued before the first ran): nothing new.
  await motorJobs.runJob({id: 'j2', projectId: ana.id, ownerId: 7, type: 'audit.run', params: {slugs: ['cdt'], auto: true}, rev: 1});
  assert.equal(finished().at(-1)?.body?.status, 'done');
  assert.equal(JSON.parse(fs.readFileSync(path.join(workspace.projectDir(ana.id), 'fact-audit.json'), 'utf8')).reports.length, 1);
  assert.equal(asked.length, 4);
});

test('a run the account queued at its time is "Programada"; "Ejecutar ahora" is still "A mano"', async () => {
  const runs = () => JSON.parse(fs.readFileSync(path.join(workspace.projectDir(ana.id), 'automations.json'), 'utf8')).runs as {trigger: string; automation: string; state: string}[];
  // Its step fails (this motor has no scraper key): what matters here is how the run started.
  await motorJobs.runJob({id: 'j3', projectId: ana.id, ownerId: 7, type: 'automation.run', params: {automation: automation.id, trigger: 'cron'}, rev: 1});
  await motorJobs.runJob({id: 'j4', projectId: ana.id, ownerId: 7, type: 'automation.run', params: {automation: automation.id}, rev: 1});
  assert.deepEqual(runs().map((r) => [r.automation, r.trigger, r.state]), [
    [automation.id, 'cron', 'error'],
    [automation.id, 'manual', 'error'],
  ]);
  assert.deepEqual(finished().slice(-2).map((r) => r.body?.status), ['done', 'done']);
});
