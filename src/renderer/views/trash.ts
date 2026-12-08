// Removing agents (spec 6.11, Task G5): swipe a sidebar row left for its trash button, or use the header's
// trash button and confirm; ⌘Z undoes the last removal for 30 s. Removing is a flag in the app's database only.
import type { Session, Snapshot } from '../../shared/types';
import { esc } from '../format';
import { currentView, navigate, refresh, snapshot } from '../router';
import { syncView } from './review';
import { execute } from '../commands';
import { stale } from '../home/tip';

const SLIDE = 112; // px the row slides to show the archive and trash buttons
const REVEAL = 40; // px of horizontal movement that reveals (or, swiping back, hides) it
const GESTURE_GAP = 200; // ms without a wheel event that ends a trackpad gesture
const UNDO_MS = 30_000;

export const TRASH = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.8 4.3h10.4M6.3 4.3V2.9h3.4v1.4M4.2 4.3l.6 8.6c0 .5.4.9.9.9h4.6c.5 0 .9-.4.9-.9l.6-8.6M6.7 6.6v5M9.3 6.6v5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const ARCHIVE = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2.4 3h11.2v2.8H2.4zM3.3 5.8v6.8c0 .5.4.9.9.9h7.6c.5 0 .9-.4.9-.9V5.8M6.4 8.4h3.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ARCHIVE_TIP = "Archive — returns when it's active again";

export const removed = (s: Session): boolean => s.trashedAt != null;
/** Archived and not removed (Remove wins): in the Archived section until anything happens (spec 6.11). */
export const archived = (s: Session): boolean => s.archivedAt != null && !removed(s);

/** The agents in sidebar order: by machine, busy first, then the most recently active. */
export const agentOrder = (snap: Snapshot): Session[] =>
  snap.machines.flatMap((M) => snap.sessions
    .filter((s) => s.machine === M.id && !removed(s) && !archived(s))
    .sort((x, y) => Number(y.status === 'busy') - Number(x.status === 'busy') || y.lastActivity - x.lastActivity));

// The row whose trash button shows (one at a time); the row being dragged or swiped and its offset; the undo.
let revealed: string | null = null;
let drag: { id: string; x0: number; base: number; off: number; pointer: boolean; moved: boolean } | null = null;
let swallowClick = false;
let undo: { id: string; name: string; timer: ReturnType<typeof setTimeout> } | null = null;

/** A machine-group row with its archive and trash buttons behind it. */
export function swipeRow(s: Session, rowHtml: string): string {
  const d = drag?.id === s.id && drag.moved ? drag : null;
  const cls = `swipe${revealed === s.id ? ' open' : ''}${d ? ' drag' : ''}`;
  return `<div class="${cls}" data-swipe="${esc(s.id)}"${d ? ` style="--off:${-d.off}px"` : ''}>${rowHtml}<button class="archbtn" data-archive="${esc(s.id)}" aria-label="Archive ${esc(s.name)}" title="${ARCHIVE_TIP}">${ARCHIVE}</button><button class="trashbtn" data-trash="${esc(s.id)}" aria-label="Remove ${esc(s.name)}" title="Remove from Switchboard">${TRASH}</button></div>`;
}

/** The Trash (or, with `archived`, the Archived) section's rows: name, machine and Restore. */
export function trashRows(snap: Snapshot, where: (s: Session, label: string) => string, keep = removed): string {
  const label = (id: string) => snap.machines.find((m) => m.id === id)?.label ?? id, at = (s: Session) => s.trashedAt ?? s.archivedAt!;
  return snap.sessions.filter(keep).sort((x, y) => at(y) - at(x))
    .map((s) => `<div class="item compact trashed"><span class="top">${where(s, label(s.machine))}<span class="name dim">${esc(s.name)}</span><span class="mlabel">${esc(label(s.machine))}</span><span class="end"><button class="chip" data-restore="${esc(s.id)}" aria-label="Restore ${esc(s.name)}">Restore</button></span></span></div>`)
    .join('');
}

/** The "Removed <name> — ⌘Z to undo" note, for the 30 s the undo lasts. */
export const undoNote = (): string => (undo ? `<div class="undo" role="status">Removed ${esc(undo.name)} — ⌘Z to undo</div>` : '');

/** The header's archive and trash buttons, beside the mute bell. */
export const headTrash = (s: Session): string =>
  `<button class="harch" data-archive="${esc(s.id)}" aria-label="${ARCHIVE_TIP}" title="${ARCHIVE_TIP}">${ARCHIVE}</button><button class="htrash" data-remove="${esc(s.id)}" aria-label="Remove this agent from Switchboard" title="Remove from Switchboard">${TRASH}</button>`;

function reveal(id: string | null): void {
  decided = null; // a swipe after Escape or a click starts afresh
  if (revealed === id) return;
  revealed = id;
  refresh();
}

/** Hides the agent with `hide`. If it's on screen, the next agent in the sidebar shows, or the home pane. */
async function leave(id: string, hide: () => Promise<void>): Promise<void> {
  const v = currentView();
  const order = agentOrder(snapshot()), i = order.findIndex((x) => x.id === id);
  const next = order[i + 1] ?? order[i - 1];
  revealed = null;
  await hide();
  if (v?.kind === 'session' && v.id === id) navigate(next ? { kind: 'session', id: next.id, tab: 'thread' } : { kind: 'home' });
  else refresh();
}

/** agent.archive: archives the agent at once, no confirm; it comes back by itself (spec 6.11). */
export const archiveAgent = (id: string): Promise<void> => leave(id, () => window.inbox.archiveSession(id));

/** agent.remove: removes the agent at once. */
export async function removeAgent(id: string): Promise<void> {
  const s = snapshot().sessions.find((x) => x.id === id);
  if (!s) return;
  clearTimeout(undo?.timer);
  const timer = setTimeout(() => {
    undo = null;
    refresh();
  }, UNDO_MS);
  undo = { id, name: s.name, timer }; // a second removal replaces the first
  await leave(id, () => window.inbox.trashSession(id));
}

/** agent.restore */
export function restoreAgent(id: string): void {
  if (undo?.id === id) {
    clearTimeout(undo.timer);
    undo = null;
  }
  void window.inbox.restoreSession(id).then(refresh).catch(console.error);
}

/** agent.undoRemove: brings back the last agent removed, within the 30 s the undo lasts. */
export const undoRemove = (): void => void (undo && restoreAgent(undo.id));
export const undoAvailable = (): boolean => undo !== null;

/** Spec 6.11: Remove and Cancel; Enter, Delete or Backspace confirms, Escape cancels. */
export function confirmRemove(s: Session): void {
  const d = document.createElement('dialog');
  d.className = 'confirm';
  d.setAttribute('aria-labelledby', 'confirm-ttl');
  d.innerHTML = `<form method="dialog"><h3 id="confirm-ttl">Remove ${esc(s.name)} from Switchboard?</h3>
    <p>Its files in ~/.claude stay.</p>
    <div class="acts"><button class="chip ghost" value="cancel">Cancel</button><button class="chip pri" value="remove" autofocus>Remove</button></div></form>`;
  d.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.preventDefault();
    d.close('remove');
  });
  d.addEventListener('close', () => {
    d.remove();
    syncView();
    if (d.returnValue === 'remove') void execute('agent.remove', { id: s.id });
  });
  document.body.append(d);
  d.showModal();
  syncView();
}

// --- swipe: a trackpad's horizontal wheel, or a mouse drag ---

const rowOf = (t: EventTarget | null): HTMLElement | null => (t instanceof Element ? t.closest<HTMLElement>('.side [data-swipe]') : null);

/** Starts following a row from where it sits now. */
const follow = (id: string, x0: number, pointer: boolean): void => {
  const base = revealed === id ? SLIDE : 0;
  drag = { id, x0, base, off: base, pointer, moved: false };
};

/** Moves the row under the finger or pointer, without redrawing the sidebar. */
function slide(off: number): void {
  if (!drag) return;
  drag.off = Math.max(0, Math.min(SLIDE, off));
  drag.moved = true;
  const el = document.querySelector<HTMLElement>(`.side [data-swipe="${CSS.escape(drag.id)}"]`);
  el?.classList.add('drag');
  el?.style.setProperty('--off', `${-drag.off}px`);
  stale(el?.closest('#side-list')); // settle's redraw must put the row back, even with nothing else changed
}

/** Ends a drag or swipe: slid past REVEAL px shows the trash button, otherwise the row slides back. */
function settle(): void {
  if (!drag) return;
  const { id, base, off } = drag;
  drag = null;
  revealed = base === 0 ? (off > REVEAL ? id : revealed) : off < SLIDE - REVEAL ? null : id;
  refresh();
}

// A trackpad gesture is a run of wheel events with no gap over GESTURE_GAP ms; it reveals or hides once.
let gestureEnd: ReturnType<typeof setTimeout> | undefined;
let decided: string | null = null; // the row this gesture has revealed or hidden
document.addEventListener('wheel', (e) => {
  const r = rowOf(e.target);
  if (!r || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  e.preventDefault();
  clearTimeout(gestureEnd);
  gestureEnd = setTimeout(() => {
    decided = null;
    if (drag && !drag.pointer) settle();
  }, GESTURE_GAP);
  const id = r.dataset.swipe!;
  if (decided === id) return; // the rest of this gesture, momentum included
  if (drag?.id !== id) follow(id, 0, false);
  drag!.x0 += e.deltaX; // the distance swiped; positive: the fingers moved left
  slide(drag!.base + drag!.x0);
  if (Math.abs(drag!.x0) > REVEAL) {
    decided = id;
    settle();
  }
}, { passive: false });

document.addEventListener('pointerdown', (e) => {
  const r = rowOf(e.target);
  if (r && e.pointerType === 'mouse' && e.button === 0 && !(e.target as Element).closest('[data-trash], [data-archive]')) follow(r.dataset.swipe!, e.clientX, true);
});
document.addEventListener('pointermove', (e) => {
  if (!drag?.pointer) return;
  const dx = drag.x0 - e.clientX; // positive: dragged left
  if (drag.moved || Math.abs(dx) > 5) slide(drag.base + dx);
});
document.addEventListener('pointerup', () => {
  if (!drag?.pointer) return;
  if (!drag.moved) return void (drag = null); // a plain click: it opens the agent
  swallowClick = true; // the click that ends a drag doesn't open the agent
  setTimeout(() => (swallowClick = false));
  settle();
});

// Capture: runs before the sidebar's own click handler.
window.addEventListener('click', (e) => {
  if (swallowClick) {
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
    return;
  }
  const t = e.target as Element;
  const b = t.closest<HTMLButtonElement>('[data-trash], [data-archive], [data-restore], .main [data-remove]');
  if (b?.dataset.trash) return void execute('agent.remove', { id: b.dataset.trash });
  if (b?.dataset.archive) return void execute('agent.archive', { id: b.dataset.archive });
  if (revealed) setTimeout(() => reveal(null)); // a click anywhere else hides it, once the click has done its job
  if (b?.dataset.restore) return void execute('agent.restore', { id: b.dataset.restore });
  const s = b?.dataset.remove ? snapshot().sessions.find((x) => x.id === b.dataset.remove) : undefined;
  if (s) confirmRemove(s);
}, true);

// ⌘Z is keybindings.json's (agent.undoRemove); the listener in palette.ts keeps it from the Edit menu's Undo.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && revealed) reveal(null);
});
