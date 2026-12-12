// Automatic updates from GitHub Releases (electron-updater).
// New versions download in the background and install when JilMart closes —
// never in the middle of a sale. The cashier can also restart straight away.
import { app, dialog, type BrowserWindow } from 'electron';

type Log = (line: string) => void;
let updater: typeof import('electron-updater').autoUpdater | null = null;
let ready = '';

export function startUpdates(win: () => BrowserWindow | null, log: Log, isServer: () => boolean) {
  if (!app.isPackaged || process.env.JILMART_NO_UPDATES === '1') return;
  try { updater = require('electron-updater').autoUpdater; } catch (e) { log('updater unavailable: ' + e); return; }
  const u = updater!;
  u.autoDownload = true;
  u.autoInstallOnAppQuit = true;
  u.logger = { info: (m: unknown) => log('update: ' + m), warn: (m: unknown) => log('update warn: ' + m),
    error: (m: unknown) => log('update error: ' + m), debug: () => {} } as never;
  u.on('update-downloaded', info => {
    ready = info.version;
    const w = win();
    const opts = {
      type: 'info' as const, title: 'JilMart POS update', noLink: true, defaultId: 1, cancelId: 1,
      message: `Version ${info.version} is ready`,
      detail: (isServer()
        ? 'Restarting takes about 10 seconds; the other tills keep selling offline meanwhile. '
        : '') + 'If you choose Later, it installs the next time JilMart closes.',
      buttons: ['Restart now', 'Later'],
    };
    void (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts))
      .then(r => { if (r.response === 0) u.quitAndInstall(true, true); });
  });
  u.on('error', e => log('update error: ' + (e?.message || e)));
  const check = () => u.checkForUpdates().catch(e => log('update check failed: ' + e));
  setTimeout(check, 30_000);                  // after the shop has started
  setInterval(check, 4 * 60 * 60_000);       // and every 4 hours
}

// "Check for updates" button in Till setup
export async function checkForUpdates(manual: boolean): Promise<{ status: string; version?: string }> {
  if (!updater) return { status: app.isPackaged ? 'unavailable' : 'dev' };
  if (ready) return { status: 'ready', version: ready };
  try {
    const r = await updater.checkForUpdates();
    const latest = r?.updateInfo?.version;
    if (latest && latest !== app.getVersion()) return { status: 'downloading', version: latest };
    return { status: 'latest', version: app.getVersion() };
  } catch (e) {
    return { status: manual ? 'error: ' + (e as Error).message : 'error' };
  }
}
