// Ask for status in the window (ask-for-status spec 5.1-5.4): the icon every place draws, the card pinned under a
// thread's header or shown in a dialog elsewhere, the toast, and the one click handler the icon, ⇧⌘U and the palette
// share (execute hands agent.askStatus's result to onAskStatusResult). The rule and every sentence: shared/status.ts.
import type { Session } from '../../shared/types';
import {
  ageChip, askedLine, askTip, blockedWhy, cantToast, cardTitle, moreLine, nothingTyped, queuedAsk, sentToast, statusChoice, whyLine,
  type AskStatusResult, type StatusChoice
} from '../../shared/status';
import { esc } from '../format';
import { renderMarkdown } from '../markdown';
import { currentView, machineOf, navigate, refresh, snapshot } from '../router';
import { execute } from '../commands';
import { flashAt, flashQuestion } from './thread';

type Shown = Exclude<StatusChoice, { kind: 'ask' }>;

/** The speech bubble with the feed's update arrow inside (the mockup's ASKI). */
export const ASKI = (n = 16): string =>
  `<svg viewBox="0 0 16 16" width="${n}" height="${n}" aria-hidden="true"><path d="M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 9.2V4.6M6.1 6.4L8 4.5l1.9 1.9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
/** The feed's update arrow. */
export const UPD = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 13V4M4.5 7.2L8 3.7l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const reuseMin = (): number => snapshot().settings.status?.reuseWithinMin ?? 5;
/** The session's status prompt waiting in the resend queue, if one is. */
const queuedOf = (s: Session) => queuedAsk(snapshot().resends, s.id);
const choiceOf = (s: Session): StatusChoice => statusChoice(snapshot().statusFacts?.[s.id], s, machineOf(s), Date.now(), reuseMin(), queuedOf(s));
const sessionOf = (id: string): Session | undefined => snapshot().sessions.find((x) => x.id === id);
const viewing = (id: string): boolean => {
  const v = currentView();
  return v?.kind === 'session' && v.id === id && v.tab === 'thread';
};

/** The icon's state and its tooltip's two lines (spec 5.1): one source for the icon and the sidebar's pending mark. */
function iconState(s: Session): { why: string | null; kind: StatusChoice['kind']; tip: [string, string] } {
  const snap = snapshot(), m = machineOf(s);
  const why = blockedWhy(s, m, snap.asks);
  const tip = askTip(s, m, snap.asks, snap.statusFacts?.[s.id], Date.now(), reuseMin(), queuedOf(s));
  return { why, kind: why ? 'ask' : choiceOf(s).kind, tip };
}

/** What Ask for status shows instead of asking, when that is the update `itemId` (spec 5.5's home card); else null. */
export function showsUpdate(s: Session, itemId: string): Extract<StatusChoice, { kind: 'recent' | 'unchanged' }> | null {
  if (blockedWhy(s, machineOf(s), snapshot().asks)) return null; // a click says why it can't, it shows nothing
  const c = choiceOf(s);
  return (c.kind === 'recent' || c.kind === 'unchanged') && c.update.itemId === itemId ? c : null;
}

/** The session's status request still waiting for its reply (or its prompt queued to be typed), else null. */
export function pendingAsk(s: Session): Extract<StatusChoice, { kind: 'pending' }> | null {
  const c = choiceOf(s);
  return c.kind === 'pending' ? c : null;
}

/**
 * The Ask for status icon button (spec 5.1): a filled dot while asked, a ring when clicking shows the previous update.
 * `key` tells apart placements of one agent on the same pane (Home's tile and cards), so focus and the tooltip follow
 * the right one across a redraw.
 */
export function askIcon(s: Session, where: 'head' | 'row' | 'mini', key = ''): string {
  const { why, kind: k, tip: [t1, t2] } = iconState(s);
  const st = k === 'pending' ? 'st-pending' : k === 'ask' ? '' : 'st-reuse';
  return `<button type="button" class="aski at-${where} ${st}" data-ask="${esc(s.id)}"${why ? ' aria-disabled="true"' : ''} aria-label="${esc(`${t1}. ${t2}`)}" data-tip="${esc(t1)}" data-tip2="${esc(t2)}" data-tipid="ask-${where}-${esc(s.id)}${key ? `-${esc(key)}` : ''}">${ASKI(where === 'head' ? 16 : 14)}</button>`;
}

/** A sidebar row's teal mark while pending, queued prompt included (spec 5.5), with the icon's tooltip; else ''. */
export function askedMark(s: Session): string {
  const { kind, tip: [t1, t2] } = iconState(s);
  return kind === 'pending' ? `<span class="askedmark" data-tip="${esc(t1)}" data-tip2="${esc(t2)}" data-tipid="asked-${esc(s.id)}">${ASKI(13)}</span>` : '';
}

/** What's shown instead of asking (spec 5.4): the previous update in full, or the request still waiting. */
export function reuseCard(s: Session, c: Shown, inDialog: boolean): string {
  const now = Date.now(), id = esc(s.id);
  const x = inDialog ? '' : `<button type="button" class="x" data-ask-close aria-label="Close">×</button>`;
  const live = inDialog ? '' : ' role="status"'; // pinned, it appears without taking focus: say so
  const top = (icon: string): string =>
    `<div class="rh">${icon}<b>${cardTitle(c.kind, c.kind === 'pending' && !!c.queued)}</b><span class="agechip">${esc(ageChip(c, now))}</span><span class="sp"></span>${x}</div>
    <div class="rwhy">${esc(whyLine(s.name, c, now))}</div><div class="rmore">${esc(moreLine(s.name, c, now, reuseMin(), s.status === 'busy'))}</div>`;
  const acts = (link: string): string =>
    `<div class="acts"><button type="button" class="chip pri" data-ask-anyway="${id}">${ASKI(13)}Ask anyway</button>${
      inDialog ? `<button type="button" class="chip" data-ask-open="${id}">Open thread</button>` : link
    }<span class="chint">${esc(nothingTyped(s))}</span></div>`;
  if (c.kind === 'pending' && c.queued) { // nothing typed yet: no question to show
    return `<section class="reuse pend"${live} aria-label="Waiting to ask for status">${top(ASKI(13))}${acts('')}</section>`;
  }
  if (c.kind === 'pending') {
    return `<section class="reuse pend"${live} aria-label="Status request waiting for a reply">${top(ASKI(13))}${acts(`<button type="button" class="linkbtn" data-ask-question="${id}">Show my question</button>`)}</section>`;
  }
  const asked = askedLine(c.update);
  return `<section class="reuse"${live} aria-label="Previous status update">${top(UPD)}${asked ? `<div class="asked">${esc(asked)}</div>` : ''}
    <div class="md rbody">${renderMarkdown(c.update.text)}</div>${acts(`<button type="button" class="linkbtn" data-ask-show="${esc(c.update.itemId)}" data-ask-ts="${c.update.ts}">Show in thread</button>`)}</section>`;
}

// The card pinned in a thread: which session and what it showed, redrawn from each Snapshot's facts while they still
// give that choice.
let pin: { id: string; kind: Shown['kind'] } | null = null;

/** The pinned card for this thread's .pins slot, or ''. Another thread drawn, or the facts moved on: it closes. */
export function pinnedCard(s: Session): string {
  if (!pin) return '';
  const c = choiceOf(s);
  if (pin.id !== s.id || c.kind !== pin.kind) {
    pin = null;
    return '';
  }
  return reuseCard(s, c as Shown, false);
}

/** The one handler every icon uses: blocked, a toast; otherwise the command, whose result execute hands on. */
export async function askStatus(id: string, fresh = false): Promise<void> {
  const s = sessionOf(id);
  if (!s) return;
  const why = blockedWhy(s, machineOf(s), snapshot().asks);
  if (why) return toast(cantToast(s.name, why));
  if (pin?.id === id) pin = null; // asking again: the card goes
  await execute('agent.askStatus', { id, fresh });
}

/** agent.askStatus's result, from execute: the card when the thread is on screen, else the dialog; a send elsewhere, a toast. */
export function onAskStatusResult(id: string, r: AskStatusResult): void {
  const s = sessionOf(id);
  if (!s) return;
  if (r.asked) {
    if (pin?.id === id) pin = null;
    if (!viewing(id)) toast(sentToast(s));
    return refresh();
  }
  if ('held' in r) return toast(cantToast(s.name, r.detail));
  const cur = choiceOf(s); // pending: with the resend queue's count, when its prompt is queued
  const c: Shown =
    r.shown === 'pending' ? (cur.kind === 'pending' ? cur : { kind: 'pending', askedAt: r.askedAt ?? Date.now() })
      : r.shown === 'recent' ? { kind: 'recent', update: r.update!, since: snapshot().statusFacts?.[id]?.since ?? 0 }
        : { kind: 'unchanged', update: r.update! };
  if (viewing(id)) {
    pin = { id, kind: c.kind };
    return refresh();
  }
  openDialog(s, c);
}

/** A failed agent.askStatus (held at send time, or refused), from execute. */
export function onAskStatusError(id: string, error: string): void {
  toast(cantToast(sessionOf(id)?.name ?? id, error));
}

/** The card in a modal dialog, with Open thread (spec 5.4). showModal keeps focus inside; Esc closes it. */
function openDialog(s: Session, c: Shown): void {
  document.querySelector<HTMLDialogElement>('dialog.stdlg')?.close();
  const d = document.createElement('dialog');
  d.className = 'dlg stdlg';
  const label = c.kind !== 'pending' ? `Previous status update from ${s.name}` : c.queued ? `Waiting to ask ${s.name} for status` : `Status request to ${s.name}, waiting for a reply`;
  d.setAttribute('aria-label', label);
  d.innerHTML = `<div class="dlgh"><b>${esc(s.name)}</b><span class="sp"></span><button type="button" class="x" data-ask-close aria-label="Close">×</button></div>${reuseCard(s, c, true)}`;
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** A short note at the foot of the window for 6 s, read out politely (role=status). */
export function toast(text: string): void {
  let t = document.querySelector<HTMLElement>('body > .toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    document.body.append(t);
  }
  // Filled on the next frame: a live region inserted with its text already in it may not be read out
  requestAnimationFrame(() => (t.textContent = text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 6000);
}

document.addEventListener('click', (e) => {
  // Only the icon's data-ask is a session id: the sidebar's Waiting rows and Focus cards keep ask ids in theirs.
  const b = (e.target as Element).closest<HTMLElement>('.aski[data-ask], [data-ask-anyway], [data-ask-close], [data-ask-open], [data-ask-show], [data-ask-question]');
  if (!b) return;
  const d = b.closest('dialog');
  const { askAnyway, askOpen, askShow, askQuestion } = b.dataset;
  if (b.matches('.aski[data-ask]')) return void askStatus(b.dataset.ask!);
  if (askAnyway) {
    d?.close();
    return void askStatus(askAnyway, true);
  }
  if (b.dataset.askClose !== undefined) {
    if (d) return d.close();
    pin = null;
    return refresh();
  }
  if (askOpen) {
    d?.close();
    return navigate({ kind: 'session', id: askOpen, tab: 'thread' });
  }
  const v = currentView(); // Show in thread and Show my question: in the thread on screen
  if (askShow && v?.kind === 'session') {
    flashAt({ sessionId: v.id, id: askShow, ts: Number(b.dataset.askTs) || undefined });
    return refresh();
  }
  if (askQuestion) flashQuestion(askQuestion);
});
