import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { PanelAction, PanelApi, PanelState } from '../shared/ipc';

// The palette (colour palettes spec 5.4): inserted before the page parses, so it never paints in the wrong one.
// 'appearance:css' is APPEARANCE_CHANNEL, spelled out: a preload can't share a chunk.
let palette = webFrame.insertCSS(String(ipcRenderer.sendSync('appearance:css') ?? ''));
ipcRenderer.on('appearance:css', (_e, css: string) => {
  webFrame.removeInsertedCSS(palette);
  palette = webFrame.insertCSS(css);
});

// PANEL_CHANNEL, spelled out: importing a value from shared/ipc would make the two preloads share a
// chunk, and a sandboxed preload can't load one.
const CHANNEL = 'panel:act';
const STATE = 'panel:state'; // PANEL_STATE_CHANNEL

// A floating panel sees only its own actions, not the whole InboxApi.
const api: PanelApi = {
  act: (a: PanelAction) => ipcRenderer.invoke(CHANNEL, a),
  onState: (cb) => void ipcRenderer.on(STATE, (_e, s: PanelState) => cb(s))
};
contextBridge.exposeInMainWorld('panel', api);
