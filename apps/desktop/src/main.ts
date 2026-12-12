// JilMart POS for Windows.
//
// One app, two jobs, chosen in the first-start wizard:
//  • Main computer — runs the shop server (database, API, screens) in a
//    background process, and is a till itself.
//  • Extra till    — opens the POS from the main computer over the network.
// Either way the app gives the POS silent receipt printing, USB/COM printers
// and scales, a customer display on the second screen, start with Windows,
// and automatic updates.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, session, shell, Tray, utilityProcess,
  type IpcMainInvokeEvent, type UtilityProcess, type WebContents,
} from 'electron';
import { checkForUpdates, startUpdates } from './updates';

// ── Where things live ────────────────────────────────────────────────────────
// Tests get their own browser profile (logins, till setup) next to their data
if (process.env.JILMART_DESKTOP_DATA) app.setPath('userData', path.join(process.env.JILMART_DESKTOP_DATA, 'profile'));

// Shop data is machine-wide (every Windows user on the server PC sees the same
// shop). JILMART_DESKTOP_DATA is for tests and trying the app out.
const DATA_DIR = path.resolve(process.env.JILMART_DESKTOP_DATA
  || path.join(process.env.ProgramData || app.getPath('userData'), 'JilMart POS'));
const CONFIG_FILE = path.join(DATA_DIR, 'desktop.json');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const WEB_DIR = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'web');
const ICON = path.join(WEB_DIR, 'public', 'icons', 'icon-512.png');

export interface DesktopConfig {
  mode: 'server' | 'till';
  serverUrl: string;      // till: http://192.168.1.10:3000
  port: number;           // server: port the shop server listens on
  backupDir: string;      // server: '' = <data>/backups
  autostart: boolean;
  kiosk: boolean;         // full screen, no window frame
  displayOnSecond: boolean;
}
const DEFAULTS: DesktopConfig = {
  mode: 'server', serverUrl: '', port: 3000, backupDir: '', autostart: true, kiosk: false, displayOnSecond: true,
};

function readConfig(): DesktopConfig | null {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; } catch { return null; }
}
function writeConfig(c: DesktopConfig) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2));
}

function log(line: string) {
  if (process.env.DEBUG_DESKTOP) console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, 'desktop.log'), `${new Date().toISOString()} ${line}\n`);
  } catch { /* logging must never stop the till */ }
}

const lanAddresses = () => Object.values(os.networkInterfaces()).flat()
  .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i!.address);

const cleanUrl = (u: string) => {
  const s = u.trim().replace(/\/+$/, '');
  const url = new URL(/^https?:\/\//i.test(s) ? s : 'http://' + s);
  if (!url.port && url.protocol === 'http:' && !/^https?:\/\/[^/]+:\d+/.test(s)) url.port = '3000';
  return url.origin;
};

let config = readConfig();
const posUrl = () => !config ? '' : config.mode === 'server' ? `http://localhost:${config.port}` : config.serverUrl;
const isOurs = (origin: string) => {
  try { return !!config && new URL(origin).origin === new URL(posUrl()).origin; } catch { return false; }
};

// A till on the network is plain http. Treat that one address as secure so
// the POS keeps its offline mode (service worker) and USB devices (Web Serial).
if (config?.mode === 'till' && config.serverUrl) {
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', config.serverUrl);
}

// Only one JilMart per computer (a second start just shows the first one)
if (!app.requestSingleInstanceLock()) { log('already running — showing the open window'); app.exit(0); }

let mainWin: BrowserWindow | null = null;
let setupWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

// ── The shop server (main computer only) ─────────────────────────────────────
let server: UtilityProcess | null = null;
const instance = randomBytes(8).toString('hex');
let serverLog = '';
const restarts: number[] = [];

function startServer() {
  const c = config!;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, 'server.log');
  try { if (fs.statSync(logFile).size > 5_000_000) fs.renameSync(logFile, logFile + '.old'); } catch { /* new log */ }
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  out.write(`\n=== ${new Date().toISOString()} JilMart ${app.getVersion()} starting ===\n`);

  server = utilityProcess.fork(path.join(__dirname, 'server.cjs'), [], {
    serviceName: 'JilMart shop server',
    stdio: 'pipe',
    env: {
      ...process.env,
      PORT: String(c.port),
      DATA_DIR,
      DB_PATH: path.join(DATA_DIR, 'jilmart.db'),
      BACKUP_DIR: c.backupDir || path.join(DATA_DIR, 'backups'),
      JILMART_ENV_FILE: path.join(DATA_DIR, 'settings.env'),
      JILMART_PUBLIC_DIR: path.join(WEB_DIR, 'public'),
      POS_APP_DIR: path.join(WEB_DIR, 'pos'),
      JILMART_VENDOR_DIR: path.join(WEB_DIR, 'vendor'),
      JILMART_INSTANCE: instance,
      JILMART_DESKTOP: app.getVersion(),
    },
  });
  serverLog = '';
  const keep = (d: Buffer) => { out.write(d); serverLog = (serverLog + d.toString()).slice(-4000); };
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  server.on('exit', code => {
    out.end(`=== server stopped (code ${code}) ===\n`);
    server = null;
    if (quitting) return;
    log(`server exited with code ${code}`);
    // Crashed while the shop is open: start it again, but not in a loop
    const now = Date.now();
    restarts.push(now);
    while (restarts.length && now - restarts[0] > 60_000) restarts.shift();
    if (restarts.length <= 3 && serverWasUp) setTimeout(startServer, 1000);
  });
}
let serverWasUp = false;

async function waitForServer(url: string, ms: number, mustBeOurs: boolean): Promise<{ ok: boolean; store?: string }> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url + '/api/health', { signal: AbortSignal.timeout(2000) });
      const j = await r.json() as { app?: string; store?: string; instance?: string };
      if (r.ok && (!mustBeOurs || j.instance === instance)) return { ok: true, store: j.store };
    } catch { /* not up yet */ }
    if (mustBeOurs && !server) return { ok: false };      // it stopped: no point waiting
    await new Promise(r => setTimeout(r, 300));
  }
  return { ok: false };
}

// ── Windows ──────────────────────────────────────────────────────────────────
const preload = path.join(__dirname, 'preload.cjs');

async function createMainWindow() {
  const url = posUrl();
  const win = mainWin = new BrowserWindow({
    width: 1366, height: 820, minWidth: 1000, minHeight: 640, show: false,
    title: 'JilMart POS', icon: ICON, backgroundColor: '#f1f5f9', autoHideMenuBar: true,
    kiosk: config!.kiosk,
    webPreferences: { preload, contextIsolation: true, sandbox: true, spellcheck: false },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => { if (!config!.kiosk) win.maximize(); win.show(); });
  if (process.env.DEBUG_DESKTOP) {
    for (const ev of ['did-start-navigation', 'did-navigate', 'did-finish-load', 'did-fail-load', 'render-process-gone', 'unresponsive'] as const)
      win.webContents.on(ev as 'did-finish-load', (...a: unknown[]) => log(`window ${ev} ${a.slice(1, 3).map(x => typeof x === 'object' ? JSON.stringify(x) : x).join(' ')}`));
  }
  // The offline copy (service worker) is for tills that lose the network. The
  // main computer's server is right here, so it doesn't need one — and Electron
  // sometimes stalls on a stale one when it starts.
  const origin = new URL(url).origin;
  if (config!.mode === 'server') await win.webContents.session.clearStorageData({ origin, storages: ['serviceworkers'] }).catch(() => {});
  // (ERR_ABORTED just means another page took over, e.g. the offline page)
  const quiet = (e: unknown) => { if (!/ERR_ABORTED/.test(String(e))) log('loadURL: ' + e); };
  void win.loadURL(url + '/app/').catch(quiet);

  // Self-repair for tills: if the checkout hasn't loaded in 8 s, clear the
  // offline copy and load again (the server sends a fresh one).
  // Only when loading is stuck — not when it finished, or failed and the
  // "can't reach the server" page is showing (the offline copy is kept then)
  let settled = false;
  win.webContents.once('did-finish-load', () => { settled = true; });
  win.webContents.once('did-fail-load', () => { settled = true; });
  setTimeout(async () => {
    if (settled || win.isDestroyed()) return;
    log('checkout did not load in 8 s — clearing the offline copy and retrying');
    win.webContents.stop();
    await win.webContents.session.clearStorageData({ origin, storages: ['serviceworkers'] }).catch(() => {});
    if (!win.isDestroyed()) void win.loadURL(url + '/app/').catch(quiet);
  }, 8_000);

  // Server not reachable and nothing cached: explain, retry on its own
  win.webContents.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */ || failedUrl.startsWith('file:')) return;
    void win.loadFile(path.join(__dirname, 'offline.html'), { query: { url, error: desc, mode: config!.mode } });
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => openWindow(target));
  win.webContents.on('will-navigate', (e, target) => {
    if (!isOurs(target) && !target.startsWith('file:')) { e.preventDefault(); void shell.openExternal(target); }
  });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (input.control && input.shift && input.key.toLowerCase() === 's') openSetup(false);
    if (input.control && input.shift && input.key.toLowerCase() === 'i') win.webContents.toggleDevTools();
  });
  win.on('close', e => {
    if (quitting || config!.mode !== 'server') return;
    // Closing the main computer's window must not stop the shop by accident
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', title: 'JilMart POS', noLink: true, defaultId: 0, cancelId: 2,
      message: 'This computer is the shop server.',
      detail: 'Other tills need it. Keep it running in the background (next to the clock), or quit and stop the server?',
      buttons: ['Keep running in background', 'Quit and stop the server', 'Cancel'],
    });
    if (choice === 0) win.hide();
    if (choice === 1) { quitting = true; app.quit(); }
  });
  win.on('closed', () => { mainWin = null; });
}

// Customer display goes full screen on the second monitor; WhatsApp and other
// outside links open in the normal web browser.
function openWindow(target: string): ReturnType<Parameters<WebContents['setWindowOpenHandler']>[0]> {
  if (!isOurs(target)) {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  }
  const base = { autoHideMenuBar: true, icon: ICON, webPreferences: { preload, contextIsolation: true, sandbox: true } };
  if (new URL(target).pathname.startsWith('/display')) {
    const second = screen.getAllDisplays().find(d => d.id !== screen.getPrimaryDisplay().id);
    if (second && config!.displayOnSecond) {
      const { x, y, width, height } = second.bounds;
      return { action: 'allow', overrideBrowserWindowOptions: { ...base, x, y, width, height, fullscreen: true, frame: false } };
    }
  }
  return { action: 'allow', overrideBrowserWindowOptions: { ...base, width: 1280, height: 800 } };
}

function openSetup(first: boolean) {
  if (setupWin) { setupWin.focus(); return; }
  setupWin = new BrowserWindow({
    width: 760, height: 720, resizable: false, maximizable: false, title: 'JilMart POS — Setup', icon: ICON,
    autoHideMenuBar: true, parent: first ? undefined : mainWin ?? undefined, modal: !first && !!mainWin,
    webPreferences: { preload, contextIsolation: true, sandbox: true },
  });
  setupWin.setMenuBarVisibility(false);
  void setupWin.loadFile(path.join(__dirname, 'setup.html'), { query: { first: first ? '1' : '' } });
  setupWin.on('closed', () => {
    setupWin = null;
    // Closed the wizard without finishing, or nothing else is open
    if ((first && !readConfig()) || (!mainWin && !tray)) { quitting = true; app.quit(); }
  });
}

function createTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('JilMart POS — shop server running');
  const show = (p = '/') => {
    if (!mainWin) void createMainWindow();
    else { if (p !== '/') void mainWin.loadURL(posUrl() + p); mainWin.show(); mainWin.focus(); }
  };
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open JilMart POS', click: () => show() },
    { label: 'Back office', click: () => show('/inventory') },
    { label: 'Settings…', click: () => openSetup(false) },
    { type: 'separator' },
    { label: 'Other tills connect to:', enabled: false },
    ...lanAddresses().map(ip => ({ label: `   http://${ip}:${config!.port}`, enabled: false })),
    { type: 'separator' },
    { label: 'Quit (stops the shop server)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', () => show());
}

// ── Printing, USB devices ────────────────────────────────────────────────────
function setupSession() {
  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((_wc, permission, origin) => permission === 'serial' ? isOurs(origin) : true);
  ses.setDevicePermissionHandler(d => d.deviceType === 'serial' && isOurs(d.origin));
  // Chrome shows a list to pick the USB/COM device; Electron leaves that to us
  ses.on('select-serial-port', (event, ports, wc, callback) => {
    event.preventDefault();
    const win = BrowserWindow.fromWebContents(wc) ?? undefined;
    if (!ports.length) {
      callback('');
      void dialog.showMessageBox(win!, { type: 'warning', message: 'No USB / COM device found',
        detail: 'Check the cable and that the device is switched on. Some printers and scales need their Windows driver installed first.' });
      return;
    }
    const labels = ports.map(p => [p.portName, p.displayName].filter(Boolean).join(' — ') || p.portId);
    void dialog.showMessageBox(win!, { type: 'question', title: 'Choose the device', noLink: true,
      message: 'Which port is the device connected to?', buttons: [...labels, 'Cancel'], cancelId: labels.length })
      .then(r => callback(r.response < ports.length ? ports[r.response].portId : ''));
  });
}

const fromPos = (e: IpcMainInvokeEvent) => isOurs(e.senderFrame?.url || '');
const fromSetup = (e: IpcMainInvokeEvent) => !!setupWin && e.sender === setupWin.webContents;

ipcMain.handle('jm:info', () => ({
  version: app.getVersion(), mode: config?.mode, dataDir: DATA_DIR, addresses: lanAddresses(), port: config?.port,
}));

ipcMain.handle('jm:printers', async e => {
  if (!fromPos(e)) throw new Error('Not allowed');
  const list = await e.sender.getPrintersAsync();
  return list.map(p => ({ name: p.name, displayName: p.displayName || p.name, isDefault: (p.options as Record<string, string> | undefined)?.['is-default'] === 'true' }));
});

// Silent printing: the receipt goes straight to the Windows printer
ipcMain.handle('jm:print', async (e, html: unknown, opts: { deviceName?: string } = {}) => {
  if (!fromPos(e)) throw new Error('Not allowed');
  if (typeof html !== 'string' || html.length > 2_000_000) throw new Error('Nothing to print');
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise<void>((resolve, reject) => w.webContents.print(
      { silent: true, deviceName: String(opts.deviceName || ''), printBackground: true, margins: { marginType: 'none' } },
      (ok, reason) => ok ? resolve() : reject(new Error(reason || 'Printer did not accept the job'))));
  } finally { w.destroy(); }
  return true;
});

ipcMain.handle('jm:open-settings', e => { if (fromPos(e) || e.sender === mainWin?.webContents) openSetup(false); });
ipcMain.handle('jm:check-updates', e => fromPos(e) ? checkForUpdates(true) : null);
ipcMain.handle('jm:retry', e => { if (e.sender === mainWin?.webContents) void mainWin.loadURL(posUrl() + '/app/'); });

// ── Setup wizard ─────────────────────────────────────────────────────────────
ipcMain.handle('setup:get', e => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  return { config: config ?? DEFAULTS, first: !config, dataDir: DATA_DIR, addresses: lanAddresses(), version: app.getVersion(),
    hasDatabase: fs.existsSync(path.join(DATA_DIR, 'jilmart.db')) };
});

ipcMain.handle('setup:test', async (e, url: string) => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  let origin: string;
  try { origin = cleanUrl(url); } catch { return { ok: false, error: 'That is not a valid address' }; }
  try {
    const r = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(4000) });
    const j = await r.json() as { app?: string; store?: string };
    if (j.app !== 'jilmart-pos') return { ok: false, url: origin, error: 'Something answered, but it is not a JilMart server' };
    return { ok: true, url: origin, store: j.store };
  } catch { return { ok: false, url: origin, error: 'No JilMart server at that address' }; }
});

// Look for JilMart servers on this computer's networks (x.x.x.1 – 254)
ipcMain.handle('setup:find', async (e, port = 3000) => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  const found: { url: string; store: string }[] = [];
  const hosts = new Set<string>();
  for (const ip of lanAddresses()) {
    const net = ip.split('.').slice(0, 3).join('.');
    for (let i = 1; i < 255; i++) hosts.add(`${net}.${i}`);
  }
  const list = [...hosts];
  for (let i = 0; i < list.length; i += 64) {
    await Promise.all(list.slice(i, i + 64).map(async h => {
      const url = `http://${h}:${port}`;
      try {
        const j = await (await fetch(url + '/api/health', { signal: AbortSignal.timeout(900) })).json() as { app?: string; store?: string };
        if (j.app === 'jilmart-pos') found.push({ url, store: j.store || 'JilMart' });
      } catch { /* nobody there */ }
    }));
  }
  return found;
});

ipcMain.handle('setup:pick-folder', async e => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  const r = await dialog.showOpenDialog(setupWin!, { title: 'Folder for daily backups', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? '' : r.filePaths[0];
});

// An existing shop database (e.g. from the old "npm start" version)
ipcMain.handle('setup:pick-db', async e => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  const r = await dialog.showOpenDialog(setupWin!, { title: 'Choose the shop database (jilmart.db)',
    filters: [{ name: 'JilMart database', extensions: ['db'] }], properties: ['openFile'] });
  if (r.canceled) return null;
  return { path: r.filePaths[0], ...describeDb(r.filePaths[0]) };
});

function describeDb(file: string) {
  const Database = require('better-sqlite3');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const n = (t: string) => { try { return db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c as number; } catch { return -1; } };
    const products = n('products'), sales = n('transactions');
    if (products < 0 || sales < 0) throw new Error('This file is not a JilMart database');
    return { products, sales };
  } finally { db.close(); }
}

ipcMain.handle('setup:save', async (e, c: DesktopConfig, importDb?: string) => {
  if (!fromSetup(e)) throw new Error('Not allowed');
  const next: DesktopConfig = {
    mode: c.mode === 'till' ? 'till' : 'server',
    serverUrl: c.mode === 'till' ? cleanUrl(c.serverUrl) : '',
    port: Math.min(65535, Math.max(1024, Number(c.port) || 3000)),
    backupDir: String(c.backupDir || ''),
    autostart: !!c.autostart, kiosk: !!c.kiosk, displayOnSecond: !!c.displayOnSecond,
  };
  if (next.mode === 'server' && importDb) {
    describeDb(importDb);                              // refuse anything that is not a shop database
    if (server) { quitting = true; server.kill(); await new Promise(r => setTimeout(r, 800)); }
    const dest = path.join(DATA_DIR, 'jilmart.db');
    fs.mkdirSync(path.join(DATA_DIR, 'backups'), { recursive: true });
    for (const ext of ['', '-wal', '-shm']) {        // keep what was there, never overwrite it
      if (fs.existsSync(dest + ext)) fs.renameSync(dest + ext, path.join(DATA_DIR, 'backups', `before-import-${Date.now()}.db${ext}`));
    }
    const Database = require('better-sqlite3');
    const src = new Database(importDb, { readonly: true });
    try { await src.backup(dest); } finally { src.close(); }   // safe even if the old server is still running
    log(`imported database from ${importDb}`);
  }
  writeConfig(next);
  // Only the installed app goes into Windows startup (never a development copy or a test run)
  if (app.isPackaged && !process.env.JILMART_DESKTOP_DATA) app.setLoginItemSettings({ openAtLogin: next.autostart });
  log(`settings saved: ${next.mode}`);
  quitting = true;
  server?.kill();
  if (process.env.JILMART_NO_RELAUNCH !== '1') app.relaunch();
  app.exit(0);
  return true;
});

// ── Start ────────────────────────────────────────────────────────────────────
app.on('second-instance', () => {
  const w = mainWin ?? setupWin;
  if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
});

app.on('window-all-closed', () => {
  // Main computer keeps serving the other tills from the tray
  if (config?.mode !== 'server' || quitting) app.quit();
});

app.on('before-quit', () => { quitting = true; server?.kill(); });

process.on('uncaughtException', err => log('uncaught: ' + (err.stack || err.message)));

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  setupSession();
  if (!config) { openSetup(true); return; }

  log(`starting as ${config.mode} (${posUrl()})`);
  if (config.mode === 'server') {
    startServer();
    const up = await waitForServer(posUrl(), 45_000, true);
    if (!up.ok) {
      const inUse = /EADDRINUSE/.test(serverLog);
      const choice = dialog.showMessageBoxSync({
        type: 'error', title: 'JilMart POS', noLink: true, buttons: ['Open settings', 'Quit'], defaultId: 0,
        message: inUse ? `Port ${config.port} is already in use` : 'The shop server did not start',
        detail: inUse
          ? 'Another JilMart server is probably running on this computer (for example the old "npm start" window). Close it and start JilMart again, or choose another port in settings.'
          : `Details are in ${path.join(LOG_DIR, 'server.log')}\n\n${serverLog.slice(-800)}`,
      });
      quitting = true; server?.kill();
      if (choice === 0) { quitting = false; openSetup(false); } else app.quit();
      return;
    }
    log('server is up');
    serverWasUp = true;
    createTray();
  }
  await createMainWindow();
  startUpdates(() => mainWin, log, () => config?.mode === 'server');
});
