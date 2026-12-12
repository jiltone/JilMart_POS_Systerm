// What the POS screens (and the setup wizard) may ask of the desktop app.
// The main process checks who is asking before doing anything.
import { contextBridge, ipcRenderer } from 'electron';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('jmDesktop', {
  isDesktop: true,
  info: call('jm:info'),
  printers: call('jm:printers'),
  print: call('jm:print'),
  openSettings: call('jm:open-settings'),
  checkForUpdates: call('jm:check-updates'),
  retry: call('jm:retry'),
  setup: {
    get: call('setup:get'),
    test: call('setup:test'),
    find: call('setup:find'),
    pickFolder: call('setup:pick-folder'),
    pickDb: call('setup:pick-db'),
    save: call('setup:save'),
  },
});
