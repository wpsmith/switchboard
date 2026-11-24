import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, CLAUDE_CHANNELS, CLAUDE_EVENT_CHANNEL, NAVIGATE_CHANNEL, REVIEW_CHANNELS, RUN_COMMAND_CHANNEL, type ClaudeEvent, type InboxApi, type NavigateTo } from '../shared/ipc';
import type { RunCommand } from '../shared/commands';
import type { Snapshot } from '../shared/types';
import type { SearchEvent } from '../shared/search';

const api: Record<string, unknown> = {};
for (const [k, ch] of Object.entries({ ...CHANNELS, ...REVIEW_CHANNELS, ...CLAUDE_CHANNELS })) api[k] = (...args: unknown[]) => ipcRenderer.invoke(ch, ...args);
api.onSnapshot = (cb: (s: Snapshot) => void) => {
  const h = (_e: IpcRendererEvent, s: Snapshot) => cb(s);
  ipcRenderer.on(CHANNELS.onSnapshot, h);
  return () => ipcRenderer.off(CHANNELS.onSnapshot, h);
};
api.onSearchEvent = (cb: (e: SearchEvent) => void) => {
  const h = (_e: IpcRendererEvent, e: SearchEvent) => cb(e);
  ipcRenderer.on(CHANNELS.onSearchEvent, h);
  return () => ipcRenderer.off(CHANNELS.onSearchEvent, h);
};
api.onNavigate = (cb: (v: NavigateTo) => void) => {
  const h = (_e: IpcRendererEvent, v: NavigateTo) => cb(v);
  ipcRenderer.on(NAVIGATE_CHANNEL, h);
  return () => ipcRenderer.off(NAVIGATE_CHANNEL, h);
};
api.onRunCommand = (cb: (c: RunCommand) => void) => {
  const h = (_e: IpcRendererEvent, c: RunCommand) => cb(c);
  ipcRenderer.on(RUN_COMMAND_CHANNEL, h);
  return () => ipcRenderer.off(RUN_COMMAND_CHANNEL, h);
};
api.onClaudeEvent = (cb: (e: ClaudeEvent) => void) => {
  const h = (_e: IpcRendererEvent, e: ClaudeEvent) => cb(e);
  ipcRenderer.on(CLAUDE_EVENT_CHANNEL, h);
  return () => ipcRenderer.off(CLAUDE_EVENT_CHANNEL, h);
};
// Test-only: main answers this channel only with SWITCHBOARD_FAKE set; otherwise the call rejects.
api.__calls = () => ipcRenderer.invoke('inbox:__calls');

contextBridge.exposeInMainWorld('inbox', api as unknown as InboxApi);
