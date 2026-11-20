import { contextBridge, ipcRenderer } from 'electron';
import type { PanelAction, PanelApi } from '../shared/ipc';

// PANEL_CHANNEL, spelled out: importing a value from shared/ipc would make the two preloads share a
// chunk, and a sandboxed preload can't load one.
const CHANNEL = 'panel:act';

// A floating panel sees only its own actions, not the whole InboxApi.
const api: PanelApi = { act: (a: PanelAction) => ipcRenderer.invoke(CHANNEL, a) };
contextBridge.exposeInMainWorld('panel', api);
