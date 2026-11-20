import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, NAVIGATE_CHANNEL, REVIEW_CHANNELS, type InboxApi, type NavigateTo } from '../shared/ipc';
import type { Snapshot } from '../shared/types';

const api: Record<string, unknown> = {};
for (const [k, ch] of Object.entries({ ...CHANNELS, ...REVIEW_CHANNELS })) api[k] = (...args: unknown[]) => ipcRenderer.invoke(ch, ...args);
api.onSnapshot = (cb: (s: Snapshot) => void) => {
  const h = (_e: IpcRendererEvent, s: Snapshot) => cb(s);
  ipcRenderer.on(CHANNELS.onSnapshot, h);
  return () => ipcRenderer.off(CHANNELS.onSnapshot, h);
};
api.onNavigate = (cb: (v: NavigateTo) => void) => {
  const h = (_e: IpcRendererEvent, v: NavigateTo) => cb(v);
  ipcRenderer.on(NAVIGATE_CHANNEL, h);
  return () => ipcRenderer.off(NAVIGATE_CHANNEL, h);
};
// Test-only: main answers this channel only with SWITCHBOARD_FAKE set; otherwise the call rejects.
api.__calls = () => ipcRenderer.invoke('inbox:__calls');

contextBridge.exposeInMainWorld('inbox', api as unknown as InboxApi);
