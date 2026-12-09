// Which view the main pane shows, plus the latest Snapshot every view reads. Views register themselves
// (views/*.ts, loaded by main.ts), so adding a view never touches main.ts (Ruling 4).
import type { Machine, MachineState, Session, Snapshot } from '../shared/types';
import { setRemovedOf, stop as stopSearch } from './search/state';

export type View =
  | { kind: 'session'; id: string; tab: 'thread' | string }
  | { kind: 'saved' }
  | { kind: 'new' }
  | { kind: 'notif'; agent?: string } // `agent`: opened at that agent's rules (notification rules spec 7)
  | { kind: 'appearance'; edit?: 'new' | 'import' | string; from?: string } // colour palettes spec 5.8; `edit` opens the editor (5.9)
  | { kind: 'all'; json?: 'settings' | 'keybindings' } // All settings (spec 5.4); `json`: that file in the JSON editor
  | { kind: 'asks' }
  | { kind: 'hook' }
  | { kind: 'setup' } // Setup (setup spec 4)
  | { kind: 'beta' } // Beta features (cafe spec 3.2)
  | { kind: 'review'; id: string }
  | { kind: 'signin'; machine: string }
  | { kind: 'claude'; path?: string; project?: string }
  | { kind: 'keys' }
  | { kind: 'home' } // the home pane: Home, Overview or Focus (home feed spec 5.1)
  | { kind: 'search' }; // the Search view (search spec 5.1)

type Render = (root: HTMLElement, v: View) => void;

/** The settings screens. They open in the Settings modal, over the main pane, which keeps what it showed. */
export const SETTINGS_KINDS = ['setup', 'all', 'asks', 'notif', 'appearance', 'beta', 'keys', 'claude', 'hook'] as const;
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
let guard: ((next: View) => boolean) | null = null;

export function registerView(kind: View['kind'], render: (root: HTMLElement, v: View) => void): void {
  views.set(kind, render);
}

/** views/settings-modal.ts: opens, updates or (given null) closes the modal, returning the pane a screen draws in. */
export function registerModal(m: (v: View | null) => HTMLElement | null): void {
  modal = m;
}

/**
 * A screen with unsaved work (the Claude settings editor) checks every navigation first: `fn(next)` false stays put,
 * and the guard calls navigate(next) again itself once the work is saved or dropped. null removes it.
 */
export function guardLeave(fn: ((next: View) => boolean) | null): void {
  guard = fn;
}

/**
 * A settings screen opens the modal on it, unless `inMain`: the Setup and hook offers at launch show in the main pane, so the
 * window stays usable. Any other view goes to the main pane and closes the modal. `preview`: the search sidebar's
 * preview of a session, which doesn't mark it seen (ruling R1) until endPreview(); any other move to a view opens it.
 */
export function navigate(v: View, inMain = false, preview = false): void {
  if (guard && !guard(v)) return;
  if (isSettings(v.kind) && !inMain) settings = v;
  else {
    settings = null;
    // Leaving the Search view, by any way, stops its search (spec 5.11); a sidebar preview isn't leaving it: that
    // search is the sidebar's own
    if (view?.kind === 'search' && v.kind !== 'search' && !preview) stopSearch();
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

/** Esc or × on the modal: the guard is asked first, with the main pane's view as where it goes. */
export function leaveSettings(): void {
  if (settings && guard && view && !guard(view)) return;
  closeSettings();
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
setRemovedOf((id) => snap?.sessions.find((s) => s.id === id)?.trashedAt != null);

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
  const restore = keepPlace(pane);
  views.get(settings.kind)?.(pane, settings);
  restore();
}

/** Where `el` sits under `root`, as child indexes. A redraw of the same screen rebuilds the same shape. */
const pathOf = (root: Element, el: Element): number[] | null => {
  const p: number[] = [];
  for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
    if (!e.parentElement) return null;
    p.unshift([...e.parentElement.children].indexOf(e));
  }
  return p;
};
const atPath = (root: Element, p: number[]): Element | null => p.reduce<Element | null>((e, i) => e?.children[i] ?? null, root);

/**
 * Settings screens redraw from each Snapshot, often by rewriting their HTML, which would put every scrolled list back
 * at the top and drop focus from the control just changed. This keeps both, for every screen in the modal: the scroll
 * of whatever scrolled, and focus on the control in the same place, when the redraw took it away.
 */
function keepPlace(root: HTMLElement): () => void {
  const scrolled = [...root.querySelectorAll<HTMLElement>('*')].filter((e) => e.scrollTop > 0).map((e) => [pathOf(root, e), e.scrollTop] as const);
  const active = document.activeElement;
  const had = active && active !== root && root.contains(active) ? { sel: selectorOf(active), path: pathOf(root, active) } : null;
  return () => {
    for (const [p, top] of scrolled) {
      const e = p && atPath(root, p);
      if (e && e.scrollTop !== top) e.scrollTop = top;
    }
    if (!had || root.contains(document.activeElement)) return; // still focused: the screen kept it itself
    // The same control: by what names it (a row can gain a Reset button before it), else by where it was.
    const same = had.sel ? root.querySelectorAll(had.sel) : [];
    const el = same.length === 1 ? same[0] : had.path && atPath(root, had.path);
    (el as HTMLElement | null)?.focus({ preventScroll: true });
  };
}

/** A selector from the attributes that name a control (aria-label, name, id, data-*), or null when it has none. */
function selectorOf(el: Element): string | null {
  const attrs = [...el.attributes].filter((a) => /^(aria-label|name|id|data-.+)$/.test(a.name));
  return attrs.length ? el.localName + attrs.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : null;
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
