import { BrowserWindow, ipcMain } from 'electron';
import { CHANNELS, NAVIGATE_CHANNEL, RUN_COMMAND_CHANNEL, type CoreApi, type NavigateTo } from '../shared/ipc';
import type { RunCommand } from '../shared/commands';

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
  sendWhenLoaded(win, NAVIGATE_CHANNEL, v);
}

/** Runs a `runsIn: 'renderer'` command in the window, once its page has loaded. */
export function runInWindow(win: BrowserWindow, c: RunCommand): void {
  sendWhenLoaded(win, RUN_COMMAND_CHANNEL, c);
}

function sendWhenLoaded(win: BrowserWindow, channel: string, v: unknown): void {
  const wc = win.webContents;
  if (wc.isLoading()) wc.once('did-finish-load', () => wc.send(channel, v));
  else wc.send(channel, v);
}
