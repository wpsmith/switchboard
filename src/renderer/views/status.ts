// Ask for status in the window (ask-for-status spec 5.1-5.4): the icon every place draws, the card pinned under a
// thread's header or shown in a dialog elsewhere, the toast, and the one click handler the icon, ⇧⌘U and the palette
// share (execute hands agent.askStatus's result to onAskStatusResult). The rule and every sentence: shared/status.ts.
import type { Session } from '../../shared/types';
import type { CommandResult } from '../../shared/commands';
import {
  ageChip, allAskedLine, allLabel, allPendingLine, allRecentLine, allResultHead, allResultLine, askedLine, askTip, blockedWhy, cantToast, cardTitle,
  hhmm, moreLine, nothingTyped, queuedAsk, sentToast, skipWhy, statusChoice, whyLine, type AskStatusResult, type StatusChoice
} from '../../shared/status';
import { esc } from '../format';
import { renderMarkdown } from '../markdown';
import { currentView, machineOf, navigate, refresh, snapshot } from '../router';
import { execute } from '../commands';
import { flashAt, flashQuestion } from './thread';
import { busy } from '../home/cards';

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
  if (blockedWhy(s, machineOf(s), snapshot().asks)) return null; // as the icon and the sidebar mark show it: blocked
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

/**
 * The one handler every icon uses: blocked, a toast; otherwise the command, whose result execute hands on.
 * `quiet` (Ask all running): no toast, card or dialog; the caller gets the result and shows its own.
 */
export async function askStatus(id: string, fresh = false, quiet = false): Promise<CommandResult | void> {
  const s = sessionOf(id);
  if (!s) return quiet ? { ok: false, error: `There's no agent ${id}.` } : undefined;
  const why = blockedWhy(s, machineOf(s), snapshot().asks);
  if (why) return quiet ? { ok: false, error: why } : toast(cantToast(s.name, why));
  if (pin?.id === id) pin = null; // asking again: the card goes
  if (quiet) return window.inbox.executeCommand('agent.askStatus', { id, fresh });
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
  const label = c.kind !== 'pending' ? `Previous status update from ${s.name}` : c.queued ? `Waiting to ask ${s.name} for status` : `Status request to ${s.name}, waiting for a reply`;
  showDialog(['aria-label', label], `<div class="dlgh"><b>${esc(s.name)}</b><span class="sp"></span><button type="button" class="x" data-ask-close aria-label="Close">×</button></div>${reuseCard(s, c, true)}`);
}

/** One of these dialogs at a time, modal: showModal keeps focus inside, Esc closes it, and closing removes it. */
function showDialog([attr, value]: [string, string], html: string, cls = ''): HTMLDialogElement {
  document.querySelector<HTMLDialogElement>('dialog.stdlg')?.close();
  const d = document.createElement('dialog');
  d.className = `dlg stdlg ${cls}`.trim();
  d.setAttribute(attr, value);
  d.innerHTML = html;
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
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

// --- Ask all running (spec 5.7): a confirmation over the running agents, then a dialog with what each one did.

type Row = { s: Session; c: StatusChoice };
type Done = { t: number; asked: Session[]; shown: Row[]; skipped: [Session, string][] };

const actOf = (s: Session): string => s.activity?.text.split('\n')[0] ?? '';
const dotRow = (s: Session, cls: string, inner: string): string => `<div class="row${cls}"><span class="dot busy"></span><b>${esc(s.name)}</b>${inner}</div>`;

/** agents.askStatusAll: the running agents (busy, machine connected, not removed) by what Ask for status would do. */
export function openAskAll(): void {
  const asks = snapshot().asks, now = Date.now();
  const skipped: [Session, string][] = [], yes: Row[] = [], soon: Row[] = [], reuse: Row[] = [];
  for (const s of busy()) {
    const why = skipWhy(s, asks);
    if (why) skipped.push([s, why]);
    else {
      const c = choiceOf(s);
      (c.kind === 'ask' ? yes : c.kind === 'pending' ? soon : reuse).push({ s, c });
    }
  }
  const box = ({ s }: Row, note: string, checked: boolean): string =>
    `<label class="row"><input type="checkbox" data-all="${esc(s.id)}" aria-label="${esc(note ? `${s.name}, ${note}` : s.name)}"${checked ? ' checked' : ''}><span class="dot busy"></span><b>${esc(s.name)}</b><span class="act">${esc(actOf(s))}</span>${note ? `<span class="why t">${esc(note)}</span>` : ''}</label>`;
  const note = ({ c }: Row): string => (c.kind === 'pending' ? allPendingLine(c) : c.kind === 'ask' ? '' : allRecentLine(c.update, now));
  const shownN = soon.length + reuse.length, within = reuseMin();
  const d = showDialog(['aria-labelledby', 'askall-h'], `<h3 id="askall-h">Ask all running agents for status?</h3>
    <p>Switchboard types your status prompt into each ticked agent. Busy agents read it when they finish their current step. ${within ? `Agents with an update under ${within} minute${within === 1 ? '' : 's'} old show that update instead; agents` : 'Agents'} still waiting for a reply aren't asked twice. Tick one to ask it anyway.</p>
    <h5>Will be asked</h5><div class="list">${yes.length + soon.length ? '' : '<div class="row skip">None</div>'}${yes.map((r) => box(r, '', true)).join('')}${soon.map((r) => box(r, note(r), false)).join('')}</div>
    ${reuse.length ? `<h5>Will show their recent update</h5><div class="list">${reuse.map((r) => box(r, note(r), false)).join('')}</div>` : ''}
    ${skipped.length ? `<h5>Skipped</h5><div class="list">${skipped.map(([s, why]) => dotRow(s, ' skip', `<span class="why">${esc(why)}</span>`)).join('')}</div>` : ''}
    <div class="acts"><button type="button" class="chip" data-all-cancel>Cancel</button><button type="button" class="chip pri" data-all-go>${allLabel(yes.length, shownN)}</button></div>`, 'askall');
  const ticked = (): Set<string> => new Set([...d.querySelectorAll<HTMLInputElement>('input[data-all]:checked')].map((i) => i.dataset.all!));
  d.addEventListener('change', () => {
    const t = ticked();
    d.querySelector('[data-all-go]')!.textContent = allLabel(t.size, [...soon, ...reuse].filter((r) => !t.has(r.s.id)).length);
  });
  // While the sends run, Cancel and Esc wait: closing wouldn't stop them. Go and Cancel are aria-disabled, not disabled,
  // so focus stays on them; Esc is caught on the document too, wherever focus is.
  let sending = false;
  const holdEsc = (e: KeyboardEvent): void => void (sending && e.key === 'Escape' && e.preventDefault());
  document.addEventListener('keydown', holdEsc, true);
  d.addEventListener('close', () => document.removeEventListener('keydown', holdEsc, true));
  d.addEventListener('cancel', (e) => sending && e.preventDefault());
  d.addEventListener('click', async (e) => {
    if ((e.target as Element).closest('[data-all-cancel]')) return void (sending || d.close());
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-all-go]');
    if (!b || sending) return;
    const t = ticked();
    if (!t.size && !shownN) return d.close(); // "Done": nothing to ask or show
    sending = true;
    for (const x of d.querySelectorAll('[data-all-go], [data-all-cancel]')) x.setAttribute('aria-disabled', 'true');
    const res: Done = { t: Date.now(), asked: [], shown: [], skipped };
    // One agent.askStatus each, in turn, so each thread gets its own receipt. Each agent is read again first: the
    // facts may have moved while the dialog was open. Ticking a shown one asks it fresh.
    for (const r of [...yes, ...soon, ...reuse]) {
      const s = sessionOf(r.s.id) ?? r.s, c = choiceOf(s), why = skipWhy(s, snapshot().asks);
      if (!t.has(s.id) && r.c.kind === 'ask') continue; // you unticked it
      if (why) res.skipped.push([s, why]);
      else if (t.has(s.id)) await askOne(res, s, c.kind !== 'ask');
      else if (c.kind === 'ask') await askOne(res, s, false); // nothing to show any more: asked as one click would
      else res.shown.push({ s, c });
    }
    showResult(res);
  });
}

/**
 * Asks one agent quietly and files it under asked (as it was when sent: busy, or typed into its pane), shown (the rule
 * said so after all) or skipped (blocked or held: agent.askStatus fails with the reason).
 */
async function askOne(res: Done, s: Session, fresh: boolean): Promise<void> {
  const r = (await askStatus(s.id, fresh, true)) as CommandResult;
  if (!r.ok) res.skipped.push([s, r.error]);
  else if ((r.value as AskStatusResult).asked) res.asked.push(s);
  else res.shown.push({ s, c: choiceOf(s) });
}

/** The result (spec 5.7): who was asked, who showed their update (Show it in place, or Ask anyway), who was skipped. */
function showResult(res: Done): void {
  const html = (): string => {
    const now = Date.now(), n = res.asked.length + res.shown.length;
    const shown = res.shown.map(({ s, c: then }, i) => {
      const cur = choiceOf(sessionOf(s.id) ?? s), c = cur.kind === 'ask' ? then : cur; // as it is now, while it still shows something
      const u = c.kind === 'recent' || c.kind === 'unchanged' ? c.update : null;
      const show = u ? `<button type="button" class="lnk t" data-all-show aria-expanded="false" aria-controls="askres-u${i}">Show</button>` : '';
      return `<div class="rrow">${dotRow(s, '', `<span class="act">${esc(whyLine(s.name, c, now))}</span>${show}<button type="button" class="chip" data-all-anyway="${esc(s.id)}">Ask anyway</button>`)}${
        u ? `<div class="md rbody inset" id="askres-u${i}" hidden>${renderMarkdown(u.text)}</div>` : ''}</div>`;
    });
    return `<h3 id="askres-h">${esc(allResultHead(n))}</h3><p>${esc(allResultLine(res.asked.length, res.shown.length))}</p>
      <h5>Asked at ${hhmm(res.t)}</h5><div class="list">${res.asked.map((s) => dotRow(s, '', `<span class="act">${esc(allAskedLine(s))}</span>`)).join('') || '<div class="row skip">None</div>'}</div>
      ${shown.length ? `<h5>Not asked again</h5><div class="list">${shown.join('')}</div>` : ''}
      ${res.skipped.length ? `<h5>Skipped</h5><div class="list">${res.skipped.map(([s, why]) => dotRow(s, ' skip', `<span class="why">${esc(why)}</span>`)).join('')}</div>` : ''}
      <div class="acts"><button type="button" class="chip pri" data-ask-close autofocus>Done</button></div>`;
  };
  const d = showDialog(['aria-labelledby', 'askres-h'], html(), 'askall');
  refresh(); // the icons show what was asked
  d.addEventListener('click', async (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-all-show], [data-all-anyway]');
    if (!b) return;
    if (b.dataset.allShow !== undefined) {
      const open = b.getAttribute('aria-expanded') !== 'true';
      document.getElementById(b.getAttribute('aria-controls')!)!.hidden = !open;
      b.setAttribute('aria-expanded', String(open));
      b.textContent = open ? 'Hide' : 'Show';
      return;
    }
    const at = res.shown.findIndex((r) => r.s.id === b.dataset.allAnyway);
    if (at < 0 || b.disabled) return;
    b.disabled = true;
    const [r] = res.shown.splice(at, 1);
    await askOne(res, r!.s, true);
    d.innerHTML = html();
    d.querySelector<HTMLElement>('[data-ask-close]')!.focus();
    refresh();
  });
}
