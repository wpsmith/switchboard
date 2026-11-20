// Which view the main pane shows, plus the latest Snapshot every view reads. Views register themselves
// (views/*.ts, loaded by main.ts), so adding a view never touches main.ts (Ruling 4).
import type { Machine, MachineState, Session, Snapshot } from '../shared/types';

export type View =
  | { kind: 'session'; id: string; tab: 'thread' | string }
  | { kind: 'saved' }
  | { kind: 'new' }
  | { kind: 'notif' }
  | { kind: 'review'; id: string };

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
}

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
