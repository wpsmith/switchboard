import { BrowserWindow, ipcMain } from 'electron';
import { CHANNELS, type InboxApi } from '../shared/ipc';

/** Answers every InboxApi channel from `api`, and pushes each new Snapshot to every window. */
export function registerIpc(api: InboxApi): void {
  for (const k of Object.keys(CHANNELS) as (keyof InboxApi)[]) {
    if (k === 'onSnapshot') continue;
    const f = api[k] as (...a: unknown[]) => unknown;
    ipcMain.handle(CHANNELS[k], (_e, ...args: unknown[]) => f(...args));
  }
  api.onSnapshot((s) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(CHANNELS.onSnapshot, s);
  });
}
