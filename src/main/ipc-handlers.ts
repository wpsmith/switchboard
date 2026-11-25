import { BrowserWindow, ipcMain, Menu } from 'electron';
import { CHANNELS, CLAUDE_CHANNELS, CLAUDE_EVENT_CHANNEL, NAVIGATE_CHANNEL, RUN_COMMAND_CHANNEL, type ClaudeEvent, type CoreApi, type NavigateTo } from '../shared/ipc';
import type { RunCommand } from '../shared/commands';
import type { ClaudeSettingsService } from './claude-settings/service';
import { agentMenu } from './menu';

/** Answers every InboxApi channel from `api`, and pushes each new Snapshot and search event to every window. */
export function registerIpc(api: CoreApi): void {
  for (const k of Object.keys(CHANNELS) as (keyof CoreApi)[]) {
    if (k === 'onSnapshot' || k === 'onSearchEvent') continue;
    if (k === 'showAgentMenu') {
      // Special handling: needs window context to popup the menu (ask-for-status spec 5.5)
      ipcMain.handle(CHANNELS.showAgentMenu, async (e, sessionId: string) => {
        await api.showAgentMenu(sessionId); // Let FakeCore record the call
        const win = BrowserWindow.fromWebContents(e.sender);
        if (!win) return;
        const snap = await api.getSnapshot();
        const s = snap.sessions.find((x) => x.id === sessionId);
        if (!s) return;
        const m = snap.machines.find((x) => x.id === s.machine);
        const reuseMin = snap.settings.status?.reuseWithinMin ?? 5;
        const menu = Menu.buildFromTemplate(
          agentMenu(s, m, snap.asks, snap.statusFacts[sessionId], snap.resends, Date.now(), reuseMin, (id, args) =>
            void api.executeCommand(id, args)
          )
        );
        menu.popup({ window: win });
      });
      continue;
    }
    const f = api[k] as (...a: unknown[]) => unknown;
    ipcMain.handle(CHANNELS[k], (_e, ...args: unknown[]) => f(...args));
  }
  api.onSnapshot((s) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(CHANNELS.onSnapshot, s);
  });
  api.onSearchEvent((e) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(CHANNELS.onSearchEvent, e);
  });
}

/** Answers the claude:* channels from the settings service (plan Task 7). */
export function registerClaudeIpc(svc: ClaudeSettingsService): void {
  for (const k of Object.keys(CLAUDE_CHANNELS) as (keyof typeof CLAUDE_CHANNELS)[]) {
    const f = svc.api[k] as (...a: unknown[]) => unknown;
    ipcMain.handle(CLAUDE_CHANNELS[k], (_e, ...args: unknown[]) => f(...args));
  }
}

/** Sends a ClaudeEvent to every window. */
export function sendClaudeEvent(e: ClaudeEvent): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(CLAUDE_EVENT_CHANNEL, e);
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
