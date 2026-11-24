// Which view the main pane shows, plus the latest Snapshot every view reads. Views register themselves
// (views/*.ts, loaded by main.ts), so adding a view never touches main.ts (Ruling 4).
import type { Machine, MachineState, Session, Snapshot } from '../shared/types';

export type View =
  | { kind: 'session'; id: string; tab: 'thread' | string }
  | { kind: 'saved' }
  | { kind: 'new' }
  | { kind: 'notif' }
  | { kind: 'all' } // All settings (spec 5.4)
  | { kind: 'asks' }
  | { kind: 'hook' }
  | { kind: 'review'; id: string }
  | { kind: 'signin'; machine: string }
  | { kind: 'claude'; path?: string; project?: string }
  | { kind: 'keys' }
  | { kind: 'home' }; // the home pane: Home, Overview or Focus (home feed spec 5.1)

type Render = (root: HTMLElement, v: View) => void;

/** The settings screens. They open in the Settings modal, over the main pane, which keeps what it showed. */
export const SETTINGS_KINDS = ['all', 'asks', 'notif', 'keys', 'claude', 'hook'] as const;
type SettingsKind = (typeof SETTINGS_KINDS)[number];
const isSettings = (k: View['kind']): k is SettingsKind => (SETTINGS_KINDS as readonly string[]).includes(k);

const views = new Map<View['kind'], Render>();
let roots: { side: HTMLElement; main: HTMLElement; sidebar: (root: HTMLElement) => void } | null = null;
let view: View | null = null; // the main pane's
let settings: View | null = null; // the Settings modal's, while it's open
let shown = ''; // the view the main pane was last drawn for
let shownSettings = '';
let modal: ((v: View | null) => HTMLElement | null) | null = null;
let snap: Snapshot | null = null;

export function registerView(kind: View['kind'], render: (root: HTMLElement, v: View) => void): void {
  views.set(kind, render);
}

/** views/settings-modal.ts: opens, updates or (given null) closes the modal, returning the pane a screen draws in. */
export function registerModal(m: (v: View | null) => HTMLElement | null): void {
  modal = m;
}

/**
 * A settings screen opens the modal on it; any other view goes to the main pane and closes the modal, unless
 * `keepSettings` (the first view, under a settings screen opened at launch). `preview`: the search sidebar's preview
 * of a session, which doesn't mark it seen (ruling R1) until endPreview(); any other move to a view opens it.
 */
export function navigate(v: View, keepSettings = false, preview = false): void {
  if (isSettings(v.kind)) settings = v;
  else {
    if (!keepSettings) settings = null;
    view = v;
    previewed = preview && v.kind === 'session' ? v.id : null;
  }
  refresh();
  tellViewing();
}

/** Closes the Settings modal (Esc, its close button); the main pane is as it was. */
export function closeSettings(): void {
  if (!settings) return;
  settings = null;
  refresh();
  tellViewing();
}

// Core needs to know whose thread is on screen: an update you're looking at gets no panel (Ruling 26).
let focused = document.hasFocus();
let told: string | null | undefined;
let previewed: string | null = null;

/** The session the main pane previews (search sidebar), or null. */
export const previewing = (): string | null => previewed;

/** The previewed session is opened now: Core hears it's on screen. */
export function endPreview(): void {
  previewed = null;
  tellViewing();
}

function tellViewing(): void {
  const looking = focused && document.visibilityState === 'visible' && !settings && view?.kind === 'session' && view.tab === 'thread';
  const id = looking && view?.kind === 'session' && view.id !== previewed ? view.id : null;
  if (id === told) return;
  told = id;
  void window.inbox.setViewing(id).catch(console.error);
}

window.addEventListener('focus', () => {
  focused = true;
  tellViewing();
});
window.addEventListener('blur', () => {
  focused = false;
  tellViewing();
});
document.addEventListener('visibilitychange', tellViewing);

/** The view in front: the Settings modal's screen while it's open, else the main pane's. */
export const currentView = (): View | null => settings ?? view;
/** The main pane's view, behind the modal or not. */
export const mainView = (): View | null => view;

/** The latest Snapshot. Views only run after the first one has arrived. */
export const snapshot = (): Snapshot => snap!;

export function setSnapshot(s: Snapshot): void {
  snap = s;
  refresh();
}

export function mount(side: HTMLElement, main: HTMLElement, sidebar: (root: HTMLElement) => void): void {
  roots = { side, main, sidebar };
  refresh();
}

/** Redraws the sidebar and the current view. A different view starts from an empty pane; the same one redraws in place. */
export function refresh(): void {
  if (!roots || !snap) return;
  roots.sidebar(roots.side);
  if (view) {
    const key = JSON.stringify(view);
    if (key !== shown) {
      roots.main.replaceChildren();
      shown = key;
    }
    views.get(view.kind)?.(roots.main, view);
  }
  const pane = modal?.(settings) ?? null;
  if (!pane || !settings) return void (shownSettings = '');
  const key = JSON.stringify(settings);
  if (key !== shownSettings) {
    pane.replaceChildren();
    shownSettings = key;
  }
  views.get(settings.kind)?.(pane, settings);
}

export const STATE_WORD: Record<MachineState, string> = {
  connected: 'connected',
  connecting: 'connecting',
  'signed-out': 'signed out',
  unreachable: 'unreachable'
};

export const machineOf = (s: Session): Machine | undefined => snap?.machines.find((m) => m.id === s.machine);
export const online = (s: Session): boolean => machineOf(s)?.state === 'connected';
/** Replies and quick answers need a pane to type into on a connected machine. */
export const canSend = (s: Session): boolean => online(s) && s.target.kind !== 'none';

/** Why replies can't be sent to `s` (its machine is off, or no pane to type into), or null when they can. */
export function cantReply(s: Session): string | null {
  const m = machineOf(s);
  if (m?.state !== 'connected') return `${m?.label ?? s.machine} is ${STATE_WORD[m?.state ?? 'unreachable']}`;
  return s.target.kind === 'none' ? 'Not in tmux or herdr' : null;
}
