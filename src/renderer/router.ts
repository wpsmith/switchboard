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

const views = new Map<View['kind'], Render>();
let roots: { side: HTMLElement; main: HTMLElement; sidebar: (root: HTMLElement) => void } | null = null;
let view: View | null = null;
let shown = ''; // the view the main pane was last drawn for
let snap: Snapshot | null = null;

export function registerView(kind: View['kind'], render: (root: HTMLElement, v: View) => void): void {
  views.set(kind, render);
}

export function navigate(v: View): void {
  view = v;
  refresh();
  tellViewing();
}

// Core needs to know whose thread is on screen: an update you're looking at gets no panel (Ruling 26).
let focused = document.hasFocus();
let told: string | null | undefined;

function tellViewing(): void {
  const looking = focused && document.visibilityState === 'visible' && view?.kind === 'session' && view.tab === 'thread';
  const id = looking && view?.kind === 'session' ? view.id : null;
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

export const currentView = (): View | null => view;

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
  if (!view) return;
  const key = JSON.stringify(view);
  if (key !== shown) {
    roots.main.replaceChildren();
    shown = key;
  }
  views.get(view.kind)?.(roots.main, view);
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
