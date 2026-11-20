import { BrowserWindow, ipcMain } from 'electron';
import { CHANNELS, NAVIGATE_CHANNEL, type CoreApi, type NavigateTo } from '../shared/ipc';

/** Answers every InboxApi channel from `api`, and pushes each new Snapshot to every window. */
export function registerIpc(api: CoreApi): void {
  for (const k of Object.keys(CHANNELS) as (keyof CoreApi)[]) {
    if (k === 'onSnapshot') continue;
    const f = api[k] as (...a: unknown[]) => unknown;
    ipcMain.handle(CHANNELS[k], (_e, ...args: unknown[]) => f(...args));
  }
  api.onSnapshot((s) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(CHANNELS.onSnapshot, s);
  });
}

/** Opens `v` in the window's renderer, once its page has loaded (a new window is still loading). */
export function navigateTo(win: BrowserWindow, v: NavigateTo): void {
  const wc = win.webContents;
  if (wc.isLoading()) wc.once('did-finish-load', () => wc.send(NAVIGATE_CHANNEL, v));
  else wc.send(NAVIGATE_CHANNEL, v);
}
