// The videos' watcher must not hold a descriptor per file: with thousands of renders and captures that broke every
// spawn ("spawn EBADF", the agent of every automation). And it still has to hear what changes, and let go when closed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {coalescer, timing, watchTree, type TreeWatcher, type TreeWatchMode} from './tree-watch.ts';

const openFds = () => {
  for (const d of ['/dev/fd', '/proc/self/fd'])
    try {
      return fs.readdirSync(d).length;
    } catch {
      /* not this system */
    }
  return -1;
};
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-watch-')));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(25);
  }
  return fn();
}
const runs = (cmd: string) =>
  new Promise<string>((resolve) => {
    try {
      const p = spawn(cmd, [], {stdio: ['pipe', 'pipe', 'pipe']});
      p.on('error', (e) => resolve(`error ${(e as NodeJS.ErrnoException).code}`));
      p.on('close', (code) => resolve(`exit ${code}`));
    } catch (e) {
      resolve(`threw ${(e as NodeJS.ErrnoException).code}`);
    }
  });
// macOS starts an FSEvents stream asynchronously: what's written in its first instants isn't reported (a restart in the
// app rescans for that reason). The tests give it a moment before writing.
const SETTLE = process.platform === 'darwin' ? 500 : 100;
const TRUE = process.platform === 'win32' ? 'cmd.exe' : fs.existsSync('/usr/bin/true') ? '/usr/bin/true' : 'true';
const modes: TreeWatchMode[] = process.platform === 'win32' ? ['recursive'] : process.platform === 'darwin' ? ['recursive', 'dirs'] : ['dirs'];
// What the app uses on this system ('dirs' only on Linux, where every folder's watch shares the one inotify descriptor).
// Forced on macOS, 'dirs' holds one per folder, so the descriptor count is only checked for the system's own mode.
const nativeModes: TreeWatchMode[] = process.platform === 'darwin' || process.platform === 'win32' ? ['recursive'] : ['dirs'];

// Like a real project: ~90 videos, each with renders, boards and mute-test captures under out/, its src and node_modules.
function bigLibrary(root: string, videos = 90) {
  let n = 0;
  for (let v = 0; v < videos; v++) {
    const d = path.join(root, `video-${v}`);
    for (const sub of ['out/board', 'out/board2', 'out/mute', 'src/scenes', 'public/cut', 'audio', 'node_modules/remotion']) fs.mkdirSync(path.join(d, sub), {recursive: true});
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(d, 'out/board', `t${i}.png`), 'x');
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(d, 'out/board2', `t${i}.png`), 'x');
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(d, 'out/mute', `m${i}.png`), 'x');
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(d, 'src/scenes', `S${i}.tsx`), 'x');
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(d, 'public/cut', `c${i}.png`), 'x');
    for (const f of ['out/v1.mp4', 'out/v2.mp4', 'out/miniatura.png', 'caption.md', 'title.txt', 'script.md', 'audio/vo.mp3', 'node_modules/remotion/index.js']) fs.writeFileSync(path.join(d, f), 'x');
    n += 40 + 30 + 20 + 12 + 6 + 8;
  }
  return n;
}

for (const mode of nativeModes)
  test(`watching ~10,000 files (${mode}) holds a handful of descriptors and spawn still works`, {timeout: 120_000}, async () => {
    const root = tmp();
    let w: TreeWatcher | undefined;
    try {
      const files = bigLibrary(root);
      assert.ok(files >= 10_000, `${files} archivos`);
      const before = openFds();
      assert.equal(await runs(TRUE), 'exit 0');
      const changes: string[] = [];
      w = watchTree(root, {label: 'test', mode, onChange: (r) => changes.push(r)});
      assert.equal(w.state, 'watching');
      const during = openFds();
      const spawnDuring = await runs(TRUE);
      await sleep(SETTLE);
      fs.writeFileSync(path.join(root, 'video-3/out/v3.mp4'), 'x');
      assert.ok(await until(() => changes.includes('video-3/out/v3.mp4')), `oyó: ${changes.slice(0, 5)}`);
      w.close();
      await sleep(300);
      const after = openFds();
      console.log(`  ${mode}: ${files} archivos, ${w.watches} vigilancias abiertas al cerrar · descriptores antes ${before}, durante ${during}, después ${after} · spawn durante: ${spawnDuring}`);
      assert.equal(spawnDuring, 'exit 0');
      if (before >= 0) assert.ok(during - before < 50, `descriptores: ${before} → ${during}`);
      if (before >= 0) assert.ok(after - before < 10, `descriptores al cerrar: ${before} → ${after}`);
      assert.equal(w.watches, 0);
      assert.equal(await runs(TRUE), 'exit 0');
    } finally {
      w?.close();
      fs.rmSync(root, {recursive: true, force: true});
    }
  });

for (const mode of modes)
  test(`hears new, changed and deleted files and new folders, not the noise (${mode})`, async () => {
    const root = tmp();
    let w: TreeWatcher | undefined;
    try {
      fs.mkdirSync(path.join(root, 'a/out'), {recursive: true});
      fs.writeFileSync(path.join(root, 'a/caption.md'), 'uno');
      const changes = new Set<string>();
      w = watchTree(root, {label: 'test', mode, ignore: (r) => /\.log$/.test(r), onChange: (r) => changes.add(r)});
      await sleep(SETTLE);
      fs.writeFileSync(path.join(root, 'a/caption.md'), 'dos');
      fs.writeFileSync(path.join(root, 'a/out/v1.mp4'), 'x');
      fs.writeFileSync(path.join(root, 'a/out/render_v1.log'), 'x');
      fs.writeFileSync(path.join(root, 'a/.DS_Store'), 'x');
      fs.mkdirSync(path.join(root, 'a/node_modules/x'), {recursive: true});
      fs.writeFileSync(path.join(root, 'a/node_modules/x/i.js'), 'x');
      // A new video, written all at once (a folder and its files before any watch of it could exist).
      fs.mkdirSync(path.join(root, 'b/src/deep'), {recursive: true});
      fs.writeFileSync(path.join(root, 'b/src/deep/Scene.tsx'), 'x');
      assert.ok(await until(() => ['a/caption.md', 'a/out/v1.mp4', 'b/src/deep/Scene.tsx'].every((r) => changes.has(r))), [...changes].join(', '));
      // Something written later in the new folder too.
      fs.writeFileSync(path.join(root, 'b/src/deep/Other.tsx'), 'x');
      assert.ok(await until(() => changes.has('b/src/deep/Other.tsx')), [...changes].join(', '));
      fs.rmSync(path.join(root, 'a/out/v1.mp4'));
      changes.delete('a/out/v1.mp4');
      assert.ok(await until(() => changes.has('a/out/v1.mp4')), 'oye el borrado');
      await sleep(200);
      for (const r of changes) assert.ok(!/node_modules|\.DS_Store|\.log$/.test(r), `ruido: ${r}`);
      w.close();
      changes.clear();
      fs.writeFileSync(path.join(root, 'a/caption.md'), 'tres');
      await sleep(400);
      assert.equal(changes.size, 0, 'cerrado no avisa');
    } finally {
      w?.close();
      fs.rmSync(root, {recursive: true, force: true});
    }
  });

test('depth 0 hears only the folder’s own files', async () => {
  const root = tmp();
  let w: TreeWatcher | undefined;
  try {
    fs.mkdirSync(path.join(root, 'sub'));
    const changes = new Set<string>();
    w = watchTree(root, {label: 'test', depth: 0, onChange: (r) => changes.add(r)});
    await sleep(SETTLE);
    fs.writeFileSync(path.join(root, 'sub/inner.json'), 'x');
    fs.writeFileSync(path.join(root, 'audience.json'), 'x');
    assert.ok(await until(() => changes.has('audience.json')));
    await sleep(200);
    assert.ok(!changes.has('sub/inner.json'));
  } finally {
    w?.close();
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('a folder that doesn’t exist yet is waited for, and one deleted is watched again when it comes back', async () => {
  const base = tmp();
  const root = path.join(base, 'project/videos');
  let w: TreeWatcher | undefined;
  try {
    const changes = new Set<string>();
    let rescans = 0;
    const watcher = watchTree(root, {label: 'test', onChange: (r) => changes.add(r), onRescan: () => rescans++});
    w = watcher;
    assert.equal(watcher.state, 'waiting');
    fs.mkdirSync(root, {recursive: true});
    assert.ok(await until(() => watcher.state === 'watching'), watcher.state);
    assert.ok(rescans >= 1);
    await sleep(SETTLE);
    fs.writeFileSync(path.join(root, 'new.txt'), 'x');
    assert.ok(await until(() => changes.has('new.txt')));
    fs.rmSync(root, {recursive: true});
    assert.ok(await until(() => watcher.state === 'waiting'), watcher.state);
    fs.mkdirSync(root, {recursive: true});
    assert.ok(await until(() => watcher.state === 'watching'), watcher.state);
    await sleep(SETTLE);
    changes.clear();
    fs.writeFileSync(path.join(root, 'again.txt'), 'x');
    assert.ok(await until(() => changes.has('again.txt')));
    watcher.close();
    assert.equal(watcher.state, 'closed');
  } finally {
    w?.close();
    fs.rmSync(base, {recursive: true, force: true});
  }
});

test('a watcher that fails starts again by itself, says to look again, and gives up after its retries', async () => {
  const root = tmp();
  const saved = {...timing};
  timing.retries = [30, 30];
  let w: TreeWatcher | undefined;
  const logged: string[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.join(' '));
  try {
    const changes = new Set<string>();
    let rescans = 0;
    const watcher = watchTree(root, {label: 'test', onChange: (r) => changes.add(r), onRescan: () => rescans++});
    w = watcher;
    watcher.simulateError(new Error('el sistema soltó la vigilancia'));
    assert.equal(watcher.state, 'retrying');
    assert.equal(watcher.watches, 0);
    assert.ok(await until(() => watcher.state === 'watching'), watcher.state);
    assert.equal(rescans, 1, 'lo que pasó mientras tanto se vuelve a mirar');
    await sleep(SETTLE);
    fs.writeFileSync(path.join(root, 'after.txt'), 'x');
    assert.ok(await until(() => changes.has('after.txt')), 'vuelve a oír');
    watcher.simulateError(new Error('otra vez'));
    assert.ok(await until(() => watcher.state === 'watching'), watcher.state);
    watcher.simulateError(new Error('y otra'));
    assert.equal(watcher.state, 'failed');
    assert.equal(watcher.watches, 0);
    assert.ok(logged.some((l) => /se detuvo tras 3 intentos \(y otra\).*reinicia Reel Studio/.test(l)), logged.join('\n'));
  } finally {
    console.error = error;
    Object.assign(timing, saved);
    w?.close();
    fs.rmSync(root, {recursive: true, force: true});
  }
});

// fs.watch, counted: how many of its watchers are open. What tree-watch opens it must close.
function spyWatch(throwFor?: (p: string) => NodeJS.ErrnoException | null) {
  const real = fs.watch;
  let open = 0;
  (fs as {watch: unknown}).watch = (p: fs.PathLike, ...rest: unknown[]) => {
    const e = throwFor?.(String(p));
    if (e) throw e;
    const w = (real as (...a: unknown[]) => fs.FSWatcher)(p, ...rest);
    open++;
    const close = w.close.bind(w);
    let closed = false;
    w.close = () => {
      if (!closed) (closed = true), open--;
      close();
    };
    return w;
  };
  return {open: () => open, restore: () => void ((fs as {watch: unknown}).watch = real)};
}

test('waiting for a folder several levels down holds one watch at a time, and lets go of each parent', async () => {
  const base = tmp();
  const root = path.join(base, 'a/b/videos');
  const spy = spyWatch();
  const saved = {...timing};
  timing.missingCheck = 40;
  let w: TreeWatcher | undefined;
  try {
    const watcher = watchTree(root, {label: 'test', onChange: () => {}});
    w = watcher;
    assert.equal(watcher.state, 'waiting');
    assert.equal(spy.open(), 1);
    fs.mkdirSync(path.join(base, 'a'));
    await sleep(300);
    assert.equal(watcher.state, 'waiting');
    assert.equal(spy.open(), 1, 'the parent before is let go');
    fs.mkdirSync(path.join(base, 'a/b'));
    await sleep(300);
    assert.equal(spy.open(), 1);
    fs.mkdirSync(root);
    assert.ok(await until(() => watcher.state === 'watching'), watcher.state);
    await sleep(200); // the old checks don't start anything again
    assert.equal(spy.open(), 1, 'only the folder’s own watch');
    watcher.close();
    assert.equal(spy.open(), 0);
  } finally {
    w?.close();
    spy.restore();
    Object.assign(timing, saved);
    fs.rmSync(base, {recursive: true, force: true});
  }
});

test("'dirs': a folder it may not read is left out; a watch the OS refuses (ENOSPC) fails the watcher, not the process", async () => {
  const root = tmp();
  const err = (code: string) => Object.assign(new Error(`${code}: prueba`), {code});
  const spy = spyWatch((p) => (p.endsWith('privada') ? err('EACCES') : p.endsWith('sin-espacio') ? err('ENOSPC') : null));
  const saved = {...timing};
  timing.retries = [30];
  const logged: string[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.join(' '));
  let w: TreeWatcher | undefined;
  try {
    fs.mkdirSync(path.join(root, 'privada'));
    const changes = new Set<string>();
    const watcher = watchTree(root, {label: 'test', mode: 'dirs', onChange: (r) => changes.add(r)});
    w = watcher;
    assert.equal(watcher.state, 'watching');
    assert.ok(logged.some((l) => /no puedo vigilar privada \(EACCES\)/.test(l)), logged.join('\n'));
    await sleep(SETTLE);
    // A new folder whose watch fails inside the OS's event: the watcher retries, then gives up; nothing is thrown.
    fs.mkdirSync(path.join(root, 'sin-espacio'));
    assert.ok(await until(() => watcher.state === 'failed'), watcher.state);
    assert.ok(logged.some((l) => /se detuvo tras 2 intentos \(ENOSPC: prueba\)/.test(l)), logged.join('\n'));
    assert.equal(spy.open(), 0);
  } finally {
    console.error = error;
    w?.close();
    spy.restore();
    Object.assign(timing, saved);
    fs.rmSync(root, {recursive: true, force: true});
  }
});

test('the coalescer calls once per burst, and at least every maxWait while it lasts', async () => {
  const c = coalescer(60, 200);
  let calls = 0;
  const end = Date.now() + 500;
  while (Date.now() < end) {
    c.run('a', () => calls++);
    await sleep(20);
  }
  assert.ok(calls >= 2 && calls <= 4, `${calls} llamadas en 500 ms de cambios seguidos`);
  await sleep(120);
  const total = calls;
  assert.ok(total >= 3, `${total}`);
  c.run('b', () => calls++);
  c.run('c', () => calls++);
  c.cancel('b');
  await sleep(120);
  assert.equal(calls, total + 1, 'cancel drops only its key');
  c.run('d', () => calls++);
  c.clear();
  await sleep(120);
  assert.equal(calls, total + 1, 'clear drops everything pending');
});
