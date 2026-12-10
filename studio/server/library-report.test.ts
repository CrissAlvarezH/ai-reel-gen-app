// The Biblioteca on the web: each linked project's videos go up as this computer lists them, only when they changed
// (and again after a while), and a video that can't be read doesn't hold the rest back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import type {ReelDetail, ReelPage, ReelSummary} from '../shared/types.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-library-report-'));
process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
process.env.REEL_STUDIO_WORKSPACE = root;
process.env.REEL_STUDIO_CONFIG_DIR = path.join(root, '.cfg');

const ws = await import('./workspace.ts');
const lib = await import('./library-report.ts');

const project = (id: string) => {
  const dir = path.join(root, 'projects', id);
  fs.mkdirSync(path.join(dir, 'videos'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({name: id, created: 1}));
  return dir;
};
const video = (dir: string, slug: string, script: string) => {
  fs.mkdirSync(path.join(dir, 'videos', slug, 'audio'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'videos', slug, 'audio/vo.txt'), script);
  fs.writeFileSync(path.join(dir, 'videos', slug, 'created.txt'), '2026-11-01T10:00:00.000Z\n'); // else the first list writes it
};
const canal = project('canal');
const otro = project('otro');
ws.openProject('canal');
video(canal, 'uno', 'Primera frase. Segunda.');
video(otro, 'dos', 'Otro guion.');

const sent: {cloudId: string; reels: ReelSummary[]}[] = [];
const pages: {cloudId: string; slug: string; page: ReelPage}[] = [];
let now = 1_000_000;
lib.io.send = async (cloudId, reels) => (sent.push({cloudId, reels}), {ok: true});
lib.io.sendPage = async (cloudId, slug, page) => (pages.push({cloudId, slug, page}), {ok: true});
lib.io.linked = () => [
  {project: 'canal', cloudId: 'c-canal'},
  {project: 'otro', cloudId: 'c-otro'},
];
lib.io.now = () => now;

test('each linked project goes up with its own videos, from whichever project is open', async () => {
  await lib.reportLibraries();
  assert.deepEqual(
    sent.map((s) => [s.cloudId, s.reels.map((r) => r.slug)]),
    [
      ['c-canal', ['uno']],
      ['c-otro', ['dos']],
    ],
  );
  assert.equal(sent[0].reels[0].hook, 'Primera frase.');
  assert.equal(ws.PROJECT, 'canal', 'the open project stays open');
});

test('nothing goes up again until something changes, or a while passes', async () => {
  sent.length = 0;
  await lib.reportLibraries();
  assert.equal(sent.length, 0);
  video(canal, 'tres', 'Nuevo.');
  await lib.reportLibraries();
  assert.deepEqual(sent.map((s) => s.cloudId), ['c-canal']);
  sent.length = 0;
  now += lib.LIBRARY_REPORT.again;
  await lib.reportLibraries();
  assert.equal(sent.length, 2);
});

test('right away when asked, and an account that fails leaves the rest going up', async () => {
  sent.length = 0;
  await lib.reportNow('otro');
  assert.deepEqual(sent.map((s) => s.cloudId), ['c-otro']);
  const send = lib.io.send;
  lib.io.send = async (cloudId, reels, extras) => {
    if (cloudId === 'c-canal') throw Object.assign(new Error('sin red'), {offline: true});
    return send(cloudId, reels, extras);
  };
  sent.length = 0;
  video(canal, 'cuatro', 'Otro más.');
  video(otro, 'cinco', 'Y otro.');
  await lib.reportLibraries();
  assert.deepEqual(sent.map((s) => s.cloudId), ['c-otro']);
  lib.io.send = send;
  await lib.reportLibraries();
  assert.deepEqual(sent.map((s) => s.cloudId), ['c-otro', 'c-canal'], 'the one that failed goes up on the next round');
});

test("each video's page goes up when what it reads changes, before the list that names it", async () => {
  pages.length = 0;
  sent.length = 0;
  video(canal, 'seis', 'Una página nueva.');
  await lib.reportLibraries();
  assert.deepEqual(pages.map((p) => [p.cloudId, p.slug]), [['c-canal', 'seis']], 'only the new one');
  const page = pages[0].page;
  assert.equal((page.reel as ReelDetail).script, 'Una página nueva.');
  assert.equal(page.checks?.audience.script, true);
  assert.deepEqual(sent.map((s) => s.cloudId), ['c-canal']);
  pages.length = 0;
  fs.writeFileSync(path.join(canal, 'videos/seis/caption.md'), 'Mi caption');
  await lib.reportLibraries();
  assert.deepEqual(pages.map((p) => p.slug), ['seis'], 'its caption changed');
  assert.equal((pages[0].page.reel as ReelDetail).caption, 'Mi caption');
  pages.length = 0;
  await lib.reportLibraries();
  assert.deepEqual(pages, [], 'nothing changed');
});
