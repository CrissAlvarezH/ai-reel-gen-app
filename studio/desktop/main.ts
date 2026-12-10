// Reel Studio as a desktop app: a native window over the same local server the browser uses.
// The app starts the server itself (with Electron's own Node, so no system node is needed) unless one
// is already running on the port, in which case it just opens it. While the app is open, the browser
// keeps working too (http://localhost:4000, or the LAN IP from another Mac).
// Run from the repo with `npm run desktop`, or installed (`npm run dist` builds the macOS app, unsigned):
// then the files a new workspace starts with come inside the app (Resources/workspace, see server/workspace.ts).
// With --motor (`npm run desktop:motor`) it's the motor instead (server/motor.ts): no window and no Dock icon, only
// one in the menu bar, and a server with no UI that keeps itself running.
import fs from 'node:fs';
import path from 'node:path';
import {spawn, type ChildProcess} from 'node:child_process';
import {app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, shell, Tray} from 'electron';

const STUDIO = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT ?? 4000);
const URL = `http://localhost:${PORT}`;
// The UI's background for the system theme (src/index.css: oklch(0.145 0 0) dark, white light), so the window doesn't flash.
const bg = () => (nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff');
const fg = () => (nativeTheme.shouldUseDarkColors ? '#a1a1a1' : '#737373');

const MOTOR = process.argv.includes('--motor') || process.env.REEL_STUDIO_MOTOR === '1';

let server: ChildProcess | null = null; // only set when this app started it
let log = '';
let win: BrowserWindow | null = null;
// The motor writes what the server prints to a file too: with no window, it's the only place to read it.
let logFile: string | null = null;
let quitting = false;

const up = async () => {
  try {
    return (await fetch(`${URL}/api/workspace`)).ok; // open even before a workspace is chosen
  } catch {
    return false;
  }
};

async function ensureServer(): Promise<void> {
  if (await up()) return; // already running (npm start in a terminal): use it
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.ts'], {
    cwd: STUDIO,
    // The app's settings folder holds which workspace to use (server/workspace.ts).
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(PORT),
      REEL_STUDIO_CONFIG_DIR: app.getPath('userData'),
      ...(MOTOR ? {REEL_STUDIO_MOTOR: '1'} : {}),
      // Installed, it only listens on this machine until network access has a password (HOST=0.0.0.0 opens it).
      ...(app.isPackaged ? {REEL_STUDIO_RESOURCES: path.join(process.resourcesPath, 'workspace'), HOST: process.env.HOST ?? '127.0.0.1'} : {}),
    },
  });
  const keep = (d: Buffer) => {
    process.stdout.write(d);
    log = (log + d).slice(-4000);
    if (logFile) fs.appendFile(logFile, d, () => {});
  };
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  const mine = server;
  const exited = new Promise<never>((_, reject) => mine.once('exit', (code) => reject(new Error(`el servidor salió con código ${code}`))));
  exited.catch(() => {}); // once it's up, a later exit is the motor's to handle (keepAlive), not an unhandled rejection
  if (MOTOR) mine.once('exit', () => keepAlive(mine));
  const ready = (async () => {
    for (let i = 0; i < 120; i++) {
      if (await up()) return;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('el servidor no respondió en 30 s');
  })();
  await Promise.race([ready, exited]);
}

// Starts the server again when it stopped answering (it crashed, or was started elsewhere and died): the page's
// "Reiniciar servidor" (src/ServerDown.tsx) and the window's own page when it can't load. Its own server, if
// still alive but not answering, is stopped first. One restart at a time.
let restarting: Promise<{ok: boolean; error?: string; log?: string}> | null = null;
function restartServer() {
  restarting ??= (async () => {
    if (await up()) return {ok: true};
    const old = server;
    server = null;
    log = '';
    if (old && old.exitCode === null && old.signalCode === null) {
      const gone = new Promise((r) => old.once('exit', r));
      old.kill('SIGTERM');
      await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
      if (old.exitCode === null && old.signalCode === null) old.kill('SIGKILL');
    }
    try {
      await ensureServer();
      return {ok: true};
    } catch (e) {
      return {ok: false, error: (e as Error).message, log: log.slice(-2000)};
    }
  })().finally(() => (restarting = null));
  return restarting;
}

const page = (body: string) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><html><body style="margin:0;height:100vh;display:grid;place-items:center;background:${bg()};color:${fg()};font:14px -apple-system,system-ui,'Segoe UI',sans-serif;-webkit-app-region:drag">${body}</body></html>`,
  )}`;
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[c]!);
// The button on the window's own pages: a link to this address, which will-navigate turns into a restart
// (an http one: Electron doesn't ask will-navigate about about:blank).
const RESTART = `${URL}/__reiniciar-servidor`;
const restartButton = (label: string) =>
  `<a href="${RESTART}" style="-webkit-app-region:no-drag;display:inline-block;margin-top:16px;padding:8px 14px;border-radius:8px;background:${fg()};color:${bg()};text-decoration:none;font-weight:500">${label}</a>`;
const failedPage = (message: string, output: string) =>
  page(
    `<div style="max-width:640px"><p style="color:${nativeTheme.shouldUseDarkColors ? '#fafafa' : '#0a0a0a'}">${esc(message)}</p>${output ? `<pre style="white-space:pre-wrap;font-size:11px">${esc(output)}</pre>` : ''}${restartButton('Reiniciar servidor')}</div>`,
  );
let starting = false; // while open() or a restart loads pages itself

async function restartFromWindow() {
  if (starting) return;
  starting = true;
  await win?.loadURL(page('Reiniciando el servidor…'));
  const r = await restartServer();
  if (r.ok) await win?.loadURL(URL).catch(() => {});
  else await win?.loadURL(failedPage(`No pude arrancar el servidor: ${r.error}`, r.log ?? ''));
  starting = false;
}

async function open() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 900,
    minHeight: 600,
    title: 'Reel Studio',
    backgroundColor: bg(),
    webPreferences: {preload: path.join(import.meta.dirname, 'preload.cjs')},
    // Native Mac look: no title bar, traffic lights inside the app's header (src/index.css .desktop).
    // Windows and Linux keep the system's frame and buttons.
    ...(process.platform === 'darwin' ? {titleBarStyle: 'hiddenInset' as const, trafficLightPosition: {x: 18, y: 20}} : {autoHideMenuBar: true}),
  });
  win.on('closed', () => (win = null));

  // Links to other sites (credits, Instagram…) open in the default browser, not inside the app.
  win.webContents.setWindowOpenHandler(({url}) => {
    if (!url.startsWith(URL)) shell.openExternal(url);
    return {action: 'deny'};
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url === RESTART) {
      e.preventDefault();
      void restartFromWindow();
      return;
    }
    if (!url.startsWith(URL) && !url.startsWith('data:')) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // Reloading (⌘R) or opening a page while the server is down: say so, with a button to start it again,
  // instead of Chromium's blank error.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (starting || !isMainFrame || code === -3 /* aborted: another load replaced it */ || !url.startsWith(URL)) return;
    void win?.loadURL(failedPage('El servidor de Reel Studio no responde.', ''));
  });

  starting = true;
  await win.loadURL(page('Arrancando Reel Studio…'));
  try {
    await ensureServer();
    await win?.loadURL(URL);
  } catch (e) {
    await win?.loadURL(failedPage(`No pude arrancar el servidor: ${(e as Error).message}`, log.slice(-2000)));
  }
  starting = false;
}

/* ───── The motor: a menu bar icon over a server with no UI ───── */

type MotorInfo = {motor?: boolean; workspace: string | null; cloud: {signedIn: boolean; email: string | null; url: string; online: boolean | null}};
let tray: Tray | null = null;
let info: MotorInfo | null = null;
let phase: 'starting' | 'running' | 'down' = 'starting';
let failure = '';

async function readInfo(): Promise<MotorInfo | null> {
  try {
    const r = await fetch(`${URL}/`, {signal: AbortSignal.timeout(5000)});
    const j = (await r.json().catch(() => null)) as MotorInfo | null;
    // A server with its UI (npm start in a terminal) answers its page, not JSON: it's running all the same.
    if (j?.cloud) return j;
    const ws = (await (await fetch(`${URL}/api/workspace`)).json()) as {path?: string | null};
    const c = (await (await fetch(`${URL}/api/cloud`)).json().catch(() => null)) as {signedIn?: boolean; email?: string | null; url?: string} | null;
    return {motor: false, workspace: ws.path ?? null, cloud: {signedIn: !!c?.signedIn, email: c?.email ?? null, url: c?.url ?? '', online: null}};
  } catch {
    return null;
  }
}

// It exited on its own: start it again, waiting longer each time it keeps failing, so it's always running.
const restarts: number[] = [];
function keepAlive(proc: ChildProcess) {
  if (quitting || server !== proc) return;
  server = null;
  phase = 'down';
  refreshTray();
  const now = Date.now();
  restarts.push(now);
  while (restarts.length && now - restarts[0] > 10 * 60_000) restarts.shift();
  const wait = Math.min(5_000 * 2 ** Math.max(0, restarts.length - 1), 5 * 60_000);
  setTimeout(() => void startMotor(), wait);
}

async function startMotor() {
  phase = 'starting';
  refreshTray();
  try {
    await ensureServer();
    phase = 'running';
    failure = '';
  } catch (e) {
    phase = 'down';
    failure = (e as Error).message;
  }
  info = await readInfo();
  refreshTray();
}

async function restartMotor() {
  const old = server;
  server = null; // keepAlive leaves it alone: this restart is on purpose
  if (old && old.exitCode === null && old.signalCode === null) {
    const gone = new Promise((r) => old.once('exit', r));
    old.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    if (old.exitCode === null && old.signalCode === null) old.kill('SIGKILL');
  }
  await startMotor();
}

function refreshTray() {
  if (!tray) return;
  const c = info?.cloud;
  const status =
    phase === 'starting' ? 'Arrancando el motor…' : phase === 'down' ? `El motor no responde${failure ? `: ${failure}` : ''}` : info?.motor === false ? 'Usando el servidor con interfaz que ya estaba abierto' : 'Motor en marcha';
  const account = !c ? null : !c.signedIn ? 'Sin sesión: inicia en la app con ventana (Ajustes → Cuenta)' : c.online === false ? `${c.email}: sin conexión con tu cuenta` : `Cuenta: ${c.email}`;
  const items: Electron.MenuItemConstructorOptions[] = [
    {label: status, enabled: false},
    ...(account ? [{label: account, enabled: false}] : []),
    ...(info && !info.workspace ? [{label: 'Falta elegir la carpeta de trabajo (en la app con ventana)', enabled: false}] : []),
    {type: 'separator'},
    {label: 'Abrir Reel Studio en la web', enabled: !!c?.url, click: () => void shell.openExternal(`${c!.url}/studio/`)},
    {label: 'Ver registro', enabled: !!logFile, click: () => void shell.openPath(logFile!)},
    {label: 'Reiniciar el motor', enabled: phase !== 'starting', click: () => void restartMotor()},
    ...(app.isPackaged
      ? [
          {type: 'separator' as const},
          {
            label: 'Abrir al iniciar sesión',
            type: 'checkbox' as const,
            checked: app.getLoginItemSettings({args: ['--motor']}).openAtLogin,
            click: (m: Electron.MenuItem) => (app.setLoginItemSettings({openAtLogin: m.checked, args: ['--motor']}), refreshTray()),
          },
        ]
      : []),
    {type: 'separator'},
    {label: 'Salir', click: () => app.quit()},
  ];
  tray.setToolTip(`Reel Studio · ${status}`);
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function openMotor() {
  app.dock?.hide();
  logFile = path.join(app.getPath('userData'), 'motor.log');
  try {
    // One launch's worth, plus the one before it.
    if (fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`);
  } catch {}
  fs.appendFileSync(logFile, `\n── ${new Date().toISOString()} motor ──\n`);
  const icon = nativeImage.createFromPath(path.join(import.meta.dirname, 'icon', 'trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  refreshTray();
  void startMotor();
  // The account and the connection change while it runs: the menu says how they are now.
  setInterval(async () => {
    if (phase !== 'running') return;
    info = await readInfo();
    if (!info && server) return; // a slow answer from our own server: keepAlive hears if it really died
    refreshTray();
  }, 15_000).unref();
}

app.setName('Reel Studio');
// Same settings folder the server uses when started on its own (server/workspace.ts), unless one is given
// with --user-data-dir (e.g. to try the first run without touching the real settings).
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', path.join(app.getPath('appData'), 'Reel Studio'));

// One app at a time: opening it again focuses the existing window.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (MOTOR) return void tray?.popUpContextMenu();
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  // The welcome page's "Elegir…": a native folder picker (desktop/preload.cjs).
  ipcMain.handle('pick-folder', async (_e, defaultPath?: string) => {
    const opts = {properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[], defaultPath, buttonLabel: 'Usar esta carpeta'};
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : r.filePaths[0];
  });
  // The page's "Reiniciar servidor", when it lost the server (src/ServerDown.tsx).
  ipcMain.handle('restart-server', () => restartServer());
  app.whenReady().then(MOTOR ? openMotor : open);
  // Mac: closing the window keeps the app (and the server) in the Dock; clicking it reopens the window.
  app.on('activate', () => {
    if (!win && !MOTOR) open();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !MOTOR) app.quit();
  });
  // Stop the server only if this app started it.
  app.on('will-quit', () => {
    quitting = true;
    server?.kill('SIGTERM');
  });
}
