// A job that lasts as long as something in the background here (a research searching…): it says how it goes, stops it
// when the web asks, and ends with its error. No cloud: the motor's calls to it are answered here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-jobs-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');

const cloud = await import('./cloud.ts');
const jobs = await import('./motor-jobs.ts');
jobs.timing.progress = 5;

const JOB = {id: 'j1', projectId: 'p', type: 'research.search' as const, params: {research: 'aaaa0001'}};

function background(error: string | null) {
  let end!: (e: string | null) => void;
  const job = {stage: 'searching' as const, done: 1, total: 4, started: 1};
  return {job: () => ({...job}), busy: () => ({'tiktok-abc123': 'processing' as const}), done: new Promise<string | null>((r) => (end = r)), end: (e = error) => end(e), step: () => job.done++};
}

test('it reports how it goes, stops it when asked, and ends with its error', async () => {
  const sent: {text: string; pct?: number; data?: unknown}[] = [];
  let cancel = false;
  let stopped = 0;
  cloud.motorApi.progress = async (_id, progress) => (sent.push(progress), {cancel});
  const w = background('no encontró nada');
  const out = jobs.follow(JOB, jobs.researchFollowing(w), () => void (stopped++, w.end(null)));
  await new Promise((r) => setTimeout(r, 20));
  w.step();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(sent[0], {text: 'searching 1/4', pct: 25, data: {job: {stage: 'searching', done: 1, total: 4, started: 1}, busy: {'tiktok-abc123': 'processing'}}});
  assert.ok(sent.some((p) => p.pct === 50), 'each report is how it is then');
  cancel = true;
  assert.deepEqual(await out, {ok: true}, 'stopped: no error');
  assert.equal(stopped, 1);

  cancel = false;
  const failing = background('falta la clave de Apify');
  const out2 = jobs.follow(JOB, jobs.researchFollowing(failing), () => {});
  failing.end();
  await assert.rejects(out2, /falta la clave de Apify/);
  assert.deepEqual(await jobs.follow(JOB, null, () => {}), {ok: true}, 'nothing in the background: done');
});
