// Watching a folder tree for changes without holding one open file per file.
//
// chokidar 4 has no FSEvents: on macOS it opens a descriptor for every file and folder it watches. A project's videos/
// holds thousands of renders, boards and captures, and past ~10,240 open descriptors macOS can't hand a new pipe to a
// child process: every spawn (the agent, ffmpeg, python) failed with "spawn EBADF" while the watcher was on.
//
// Here the operating system watches the tree: fs.watch(dir, {recursive: true}) is one FSEvents stream on macOS and one
// ReadDirectoryChangesW handle on Windows, however many files there are. On Linux (and wherever recursive isn't
// native) it's one inotify watch per folder, all on the process's single inotify descriptor, skipping ignored folders
// (each video's node_modules); files cost nothing. No polling.
//
// A watcher that fails (the folder deleted, the OS dropping it) starts again by itself, a few times with a growing wait,
// and says so in the log; whoever uses it hears onRescan, since changes in between went unheard. A folder that doesn't
// exist yet is waited for by watching its nearest existing parent.
import fs from 'node:fs';
import path from 'node:path';

export type TreeWatchMode = 'recursive' | 'dirs';

export type TreeWatchOptions = {
  // For the log: "[vigilancia] <label>: …".
  label: string;
  // A path changed (created, written, renamed or deleted), relative to the folder with '/' separators.
  onChange: (rel: string) => void;
  // Changes may have gone unheard (it restarted, the folder appeared, the OS didn't say which file): look again.
  onRescan?: () => void;
  // Paths (relative, '/' separators) to leave out; a folder left out is left out with everything in it.
  ignore?: (rel: string) => boolean;
  // How deep to listen: 0 is only the folder's own entries. Unlimited when left out.
  depth?: number;
  // How to watch; the platform's best when left out (tests force 'dirs' to try the Linux way on any system).
  mode?: TreeWatchMode;
  // false: don't leave out the usual noise (isNoise) on top of ignore. Who decides by its own rules (sync) says so.
  noise?: boolean;
};

export type TreeWatcher = {
  close(): void;
  readonly dir: string;
  readonly mode: TreeWatchMode;
  // 'watching', 'waiting' (for the folder to exist), 'retrying' (after a failure), 'failed' (gave up) or 'closed'.
  readonly state: TreeWatchState;
  // How many OS watches it holds now (1 when recursive; one per folder in 'dirs').
  readonly watches: number;
  // As if the OS had reported this error: what tests use to try the restarts.
  simulateError(e: Error): void;
};
export type TreeWatchState = 'watching' | 'waiting' | 'retrying' | 'failed' | 'closed';

// Waits between restarts after a failure: it gives up after the last one (the log says so, and why).
export const timing = {retries: [1_000, 5_000, 15_000, 60_000, 300_000], healthy: 120_000, missingCheck: 30_000};

export const defaultMode = (): TreeWatchMode => (process.platform === 'darwin' || process.platform === 'win32' ? 'recursive' : 'dirs');

const posix = (p: string) => p.split(path.sep).join('/').replace(/\\/g, '/');

// Ignored in every tree: dependencies, VCS, caches, and what editors and the OS leave behind while saving.
const NOISE_DIR = /(^|\/)(node_modules|\.git|__pycache__|\.cache|\.remotion)(\/|$)/;
const NOISE_FILE = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\.#[^/]*|\.~lock[^/]*|[^/]*~|[^/]*\.(swp|swx|tmp|temp|part|crdownload|pyc))$/i;
export const isNoise = (rel: string) => NOISE_DIR.test(rel) || NOISE_FILE.test(rel);

export function watchTree(dirIn: string, opts: TreeWatchOptions): TreeWatcher {
  const dir = path.resolve(dirIn);
  const depth = opts.depth ?? Infinity;
  let mode: TreeWatchMode = depth === 0 ? 'recursive' : (opts.mode ?? defaultMode());
  const skip = (rel: string) => (opts.noise !== false && isNoise(rel)) || !!opts.ignore?.(rel);
  const tooDeep = (rel: string) => rel.split('/').length - 1 > depth;

  let state: TreeWatchState = 'waiting';
  // 'dirs': one per folder (relative path, '' the root); 'recursive': only ''.
  const watches = new Map<string, fs.FSWatcher>();
  let waiter: fs.FSWatcher | null = null;
  let timer: NodeJS.Timeout | undefined;
  let failures = 0;
  let healthyTimer: NodeJS.Timeout | undefined;

  const log = (msg: string) => console.error(`[vigilancia] ${opts.label}: ${msg}`);
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      log(`un aviso falló: ${(e as Error).message}`);
    }
  };
  const tell = (rel: string) => {
    if (!rel || skip(rel) || tooDeep(rel)) return;
    safe(() => opts.onChange(rel));
  };
  const rescan = () => opts.onRescan && safe(opts.onRescan);

  const stopAll = () => {
    for (const w of watches.values()) w.close();
    watches.clear();
    waiter?.close();
    waiter = null;
    clearTimeout(timer);
    clearTimeout(healthyTimer);
  };

  const fail = (e: Error) => {
    if (state === 'closed') return;
    stopAll();
    if (!fs.existsSync(dir)) return waitForDir(true);
    const wait = timing.retries[failures++];
    if (wait === undefined) {
      state = 'failed';
      return log(`se detuvo tras ${failures} intentos (${e.message}). Los cambios en disco ya no se avisan solos: reinicia Reel Studio.`);
    }
    state = 'retrying';
    log(`falló (${e.message}); vuelvo a intentarlo en ${Math.round(wait / 1000)} s`);
    timer = setTimeout(() => begin(true), wait);
    timer.unref();
  };

  // 'dirs': watch this folder and, unless too deep, those below it. Returns the paths found (for a new folder's files).
  const addDir = (rel: string, found: string[]) => {
    if (watches.has(rel) || state === 'closed') return;
    const abs = rel ? path.join(dir, rel) : dir;
    let w: fs.FSWatcher;
    try {
      w = fs.watch(abs, {persistent: true}, (_ev, name) => onDirEvent(rel, name == null ? null : String(name)));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Gone already (deleted while walking) is fine. A subfolder it may not read is left out, and said; anything else
      // (no inotify watches left: ENOSPC) is the watcher failing.
      if (rel && code === 'ENOENT') return;
      if (rel && (code === 'EACCES' || code === 'EPERM')) return log(`no puedo vigilar ${rel} (${code}); sigo con el resto`);
      throw e;
    }
    w.on('error', (e) => (rel ? dropDir(rel) : fail(e)));
    watches.set(rel, w);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(abs, {withFileTypes: true});
    } catch {
      return;
    }
    for (const ent of entries) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (skip(child)) continue;
      found.push(child);
      if (ent.isDirectory() && !tooDeep(`${child}/x`)) addDir(child, found);
    }
  };
  const dropDir = (rel: string) => {
    for (const [k, w] of watches)
      if (k === rel || k.startsWith(`${rel}/`)) {
        w.close();
        watches.delete(k);
      }
  };
  const onDirEvent = (parent: string, name: string | null) => {
    if (state !== 'watching') return;
    if (name == null) return rescan();
    const rel = parent ? `${parent}/${posix(name)}` : posix(name);
    if (skip(rel)) return;
    if (!parent && !fs.existsSync(dir)) return fail(new Error('la carpeta ya no existe'));
    let isDir = false;
    try {
      isDir = fs.statSync(path.join(dir, rel)).isDirectory();
    } catch {
      dropDir(rel); // deleted or renamed away
    }
    if (isDir && !watches.has(rel) && !tooDeep(`${rel}/x`)) {
      // A new folder (a new video, a new render folder): what's already in it was written before its watch existed.
      // Called from the OS's event, so a failure here goes to fail(), not up as an uncaught exception.
      const found: string[] = [];
      try {
        addDir(rel, found);
      } catch (e) {
        return fail(e as Error);
      }
      for (const f of found) tell(f);
    }
    tell(rel);
  };

  const onRecursiveEvent = (name: string | null) => {
    if (state !== 'watching') return;
    const rel = name == null ? '' : posix(name);
    // The folder itself deleted or moved comes as an event at the top: macOS names it by the folder's own name, as
    // "change". It's waited for again.
    if (!rel.includes('/') && !fs.existsSync(dir)) return fail(new Error('la carpeta ya no existe'));
    if (!rel) return rescan();
    // The folder's own event (its name, not a child of it) is no change inside.
    if (rel === path.basename(dir) && !fs.existsSync(path.join(dir, rel))) return;
    tell(rel);
  };

  const begin = (restarted: boolean) => {
    if (state === 'closed') return;
    stopAll();
    if (!fs.existsSync(dir)) return waitForDir(restarted);
    try {
      if (mode === 'recursive') {
        const w = fs.watch(dir, {persistent: true, recursive: depth > 0}, (_ev, name) => onRecursiveEvent(name == null ? null : String(name)));
        w.on('error', fail);
        watches.set('', w);
      } else addDir('', []);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      // Recursive watching isn't there on this system: the per-folder way.
      if (err.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' && mode === 'recursive') {
        mode = 'dirs';
        return begin(restarted);
      }
      return fail(err);
    }
    state = 'watching';
    if (restarted) {
      log(`vigilando otra vez ${dir}`);
      rescan();
    }
    // A watcher that has held for a while has its retries back.
    healthyTimer = setTimeout(() => (failures = 0), timing.healthy);
    healthyTimer.unref();
  };

  // The folder doesn't exist (yet, or any more): listen on the nearest parent that does, and start when it appears.
  // A slow check backs the event up, in case the parent itself is replaced.
  let waitGen = 0;
  const waitForDir = (restarted: boolean) => {
    // Called again when the nearest parent changes: the previous parent's watch and check go first.
    waiter?.close();
    waiter = null;
    clearTimeout(timer);
    const gen = ++waitGen;
    state = 'waiting';
    let parent = path.dirname(dir);
    while (!fs.existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    const current = () => state === 'waiting' && gen === waitGen;
    const check = () => {
      if (!current()) return;
      if (fs.existsSync(dir)) return begin(true);
      let p = path.dirname(dir);
      while (!fs.existsSync(p) && path.dirname(p) !== p) p = path.dirname(p);
      if (p !== parent) waitForDir(false);
    };
    try {
      const w = fs.watch(parent, {persistent: true}, check);
      w.on('error', () => {
        w.close();
        if (waiter === w) waiter = null; // the slow check goes on
      });
      waiter = w;
    } catch {
      waiter = null;
    }
    const again = () => {
      check();
      // Only this wait's own check goes on: begin() or a new wait have their own.
      if (current()) {
        timer = setTimeout(again, timing.missingCheck);
        timer.unref();
      }
    };
    timer = setTimeout(again, timing.missingCheck);
    timer.unref();
    if (restarted) rescan();
  };

  const handle: TreeWatcher = {
    dir,
    get mode() {
      return mode;
    },
    get state() {
      return state;
    },
    get watches() {
      return watches.size;
    },
    close() {
      state = 'closed';
      stopAll();
    },
    simulateError: (e) => fail(e),
  };
  begin(false);
  return handle;
}

// Many changes in a row, one call: wait ms after the last one, but never more than maxWait after the first (a render
// writing thousands of frames still shows up as it goes, not only at the end).
export function coalescer(wait: number, maxWait: number) {
  const pending = new Map<string, {timer: NodeJS.Timeout; first: number; fn: () => void}>();
  const fire = (key: string) => {
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    p.fn();
  };
  return {
    run(key: string, fn: () => void) {
      const now = Date.now();
      const p = pending.get(key);
      if (p) clearTimeout(p.timer);
      const first = p?.first ?? now;
      const delay = Math.max(0, Math.min(wait, first + maxWait - now));
      pending.set(key, {timer: setTimeout(() => fire(key), delay), first, fn});
    },
    // What's pending for this key (or for keys it accepts) is dropped.
    cancel(match: string | ((key: string) => boolean)) {
      for (const [k, p] of pending)
        if (typeof match === 'string' ? k === match : match(k)) {
          clearTimeout(p.timer);
          pending.delete(k);
        }
    },
    clear() {
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
  };
}
