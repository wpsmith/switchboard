// A session's pane: header, pinned asks, thread and composer (prototype markers 11-16), ported from renderMain.
import { THREAD_PAGE } from '../../shared/ipc';
import { pageTarget } from '../../shared/search';
import type { Session, Snapshot, ThreadItem } from '../../shared/types';
import { esc, hhmm, home } from '../format';
import { renderMarkdown } from '../markdown';
import { shownText, withImages } from '../images';
import { machineOf, navigate, online, registerView, snapshot, STATE_WORD } from '../router';
import { renderComposer } from './composer';
import { renderPins, todoBtn } from './pins';
import { paint, reviewCard, reviewFrame, reviewTabs } from './review';
import { savedAnswers } from './saved';
import { headTrash, removed } from './trash';
import { summaryBtn, summaryPanel } from './summary';
import { execute } from '../commands';
import { GEAR } from './claude-settings';
import { askIcon, pinnedCard, UPD } from './status';
import { cloudMark } from './sidebar';
import { syncTip, tipId } from '../home/tip';
import { cards, clearFind, findBar, findKey, findState, markCurrent, markThread, txCard } from '../search/find';

// The thread shown: its newest page, refetched whenever a new Snapshot arrives (the store changed), after any earlier
// pages the user loaded. more: the oldest loaded item isn't the session's first.
let thread: { id: string; snap: Snapshot | null; items: ThreadItem[]; html: string; more: boolean; loading: boolean } =
  { id: '', snap: null, items: [], html: '', more: false, loading: false };
type Target = { sessionId: string; id?: string; ts?: number; el?: string }; // el: the element to show, when not #msg-<id>
let flash: Target | null = null;
let bar: string | null = null; // the find bar last drawn in the .find slot
let marked: string | null = null; // the find key the marks were drawn for; null once the messages are redrawn

/** The newest status request in the thread shown: the pending card's Show my question scrolls to it and flashes it. */
export function flashQuestion(sessionId: string): void {
  const q = thread.id === sessionId ? thread.items.filter((x) => x.kind === 'user' && x.mark === 'status').at(-1) : undefined;
  if (!q) return;
  flash = { sessionId, id: q.id, ts: q.ts };
  const root = document.querySelector<HTMLElement>('.msgs')?.parentElement;
  if (root) paintThread(root);
}

/** The status request an update answers: the one before it in the thread, else (paged out) the facts' pairing. */
function questionOf(i: ThreadItem, snap: Snapshot): { id: string; ts: number } | undefined {
  const at = thread.items.findIndex((x) => x.id === i.id);
  const q = thread.items.slice(0, Math.max(0, at)).filter((x) => x.kind === 'user' && x.mark === 'status').at(-1);
  if (q) return q;
  const last = snap.statusFacts?.[i.sessionId]?.last;
  return last?.itemId === i.id && last.asked ? { id: last.asked.itemId, ts: last.asked.ts } : undefined;
}

/**
 * Scrolls to this message in that session and highlights it once the thread shows it (a to-do row's click, prototype
 * marker 6; a search hit), paging back as pageTarget says. Dropped when found, gone, or another session is drawn.
 */
export const flashAt = (t: Target | null): void => {
  flash = t;
};

const BELL = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 2.2a3.6 3.6 0 0 0-3.6 3.6v2.3l-1.2 2.3h9.6l-1.2-2.3V5.8A3.6 3.6 0 0 0 8 2.2zM6.6 12.2a1.4 1.4 0 0 0 2.8 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const BELL_OFF = BELL.replace('</svg>', '<path d="M2.6 2.6l10.8 10.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>');

const BELL_Z = BELL.replace('</svg>', '<path d="M11.2 1.6h3L11.2 5h3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>');

/** When a snooze of this session, or of every session of its name, ends (notification rules spec 6); null if none. */
function snoozedUntil(s: Session): number | null {
  const now = Date.now();
  const ends = (snapshot().settings.notify.snoozes ?? [])
    .filter((x) => !x.types?.length && (x.session === s.id || (!x.session && x.agent === s.name)))
    .map((x) => Date.parse(x.until))
    .filter((t) => t > now);
  return ends.length ? Math.max(...ends) : null;
}

/**
 * The session's notifications (prototype marker 28, notification rules spec 6): the bell opens its menu (mute, snooze,
 * its rules). Muted, it's struck through; snoozed, it has a "z" and says until when.
 */
function bell(s: Session): string {
  const until = s.muted ? null : snoozedUntil(s);
  const when = until === null ? '' : new Date(until).getFullYear() >= 9999 ? 'until you resume' : `until ${hhmm(until)}`;
  const state = s.muted ? 'Muted: badge only' : until !== null ? `Snoozed ${when}` : '';
  const label = `Notifications for this session${state ? `. ${state}` : ''}`;
  return `<button class="bell ${s.muted ? 'muted' : until !== null ? 'snz' : ''}" data-bell="${esc(s.id)}" data-muted="${s.muted}" aria-haspopup="menu" aria-label="${label}" title="${state || 'Mute or snooze notifications'}">${s.muted ? BELL_OFF : until !== null ? `${BELL_Z}<span>${esc(when)}</span>` : BELL}</button>`;
}

/** Opens this agent's folder in the Claude settings editor (spec 5.2). Local agents only, until the remote phase. */
const gear = (s: Session): string =>
  s.machine !== 'local' ? '' : `<button class="hbtn gear" data-claude="${esc(s.id)}" aria-label="Claude settings for this project" title="Claude settings for this project">${GEAR}</button>`;

/** Which machine a remote session runs on, by its name in the header, as the sidebar groups it; nothing on this Mac. */
function onMachine(s: Session): string {
  if (s.machine === 'local') return '';
  const M = machineOf(s);
  return `<span class="mlabel"><span class="sr">Runs on </span>${esc(M?.label ?? s.machine)}</span>${cloudMark(M)}`;
}

function via(s: Session): string {
  const M = machineOf(s);
  if (!online(s)) return `<span class="via off">${esc(M?.label ?? s.machine)} is ${M ? STATE_WORD[M.state] : 'unknown'}${cloudMark(M)}</span>`;
  if (s.target.kind === 'none') return `<span class="via off">Not in tmux or herdr</span>`;
  const remote = s.machine !== 'local' ? `, over SSH to ${esc(M?.label ?? s.machine)}${cloudMark(M)}` : '';
  return `<span class="via">Replies go to ${s.target.kind} pane ${esc(s.target.label)}${remote}</span>`;
}

function itemHtml(i: ThreadItem, snap: Snapshot): string {
  switch (i.kind) {
    case 'tools':
      return `<div class="tools">${esc(i.text)}</div>`;
    case 'receipt':
    case 'gap':
      return `<div class="receipt">${esc(i.text)}</div>`;
    case 'review':
      return reviewCard(i);
    case 'user': {
      // Prototype marker 13: "Save answer" above any reply sent to an ask.
      const saved = i.askId && savedAnswers().some((x) => x.askId === i.askId);
      const save = !i.askId ? '' : saved ? `<span class="tag done">Saved</span>` : `<button class="linkbtn" data-save="${esc(i.askId)}">Save answer</button>`;
      const st = i.mark === 'status' ? `<span class="tag st">Status request</span>` : '';
      return `<div class="m me" id="msg-${esc(i.id)}"><div class="meta">${st}${save}<span>You, ${hhmm(i.ts)}</span></div><div class="txt md">${withImages(renderMarkdown(shownText(i)), i, snap.sessions.find((x) => x.id === i.sessionId))}</div></div>`;
    }
    case 'agent': {
      const a = snap.asks.find((x) => x.itemId === i.id);
      const tag = !a
        ? ''
        : a.state === 'open'
          ? `<span class="tag open">Waiting on you</span>`
          : a.state === 'answered-in-terminal'
            ? `<span class="tag done">Answered in terminal</span><button class="linkbtn" data-reopen="${esc(a.id)}">Reopen</button>`
            : `<span class="tag done">${a.state === 'handled' ? 'Handled' : 'Answered'}</span>`;
      // Spec 5.2: an update you asked for says so, with when you asked and a way back to the question.
      const q = i.mark === 'update' ? questionOf(i, snap) : undefined;
      const upd = i.mark !== 'update' ? '' : `<b class="ulbl">${UPD} Update you asked for</b>`;
      const asked = !q ? '' : `<span>· you asked at ${hhmm(q.ts)}</span><button type="button" class="linkbtn" data-ask-show="${esc(q.id)}" data-ask-ts="${q.ts}">Show my question</button>`;
      return `<div class="m ${i.mark === 'update' ? 'supd' : ''} ${a ? 'asked' : ''} ${a && a.state !== 'open' ? 'done' : ''}" id="msg-${esc(i.id)}"><div class="meta">${upd}<span>Claude, ${hhmm(i.ts)}</span>${asked}${tag}${todoBtn(i.id)}</div><div class="txt md">${renderMarkdown(i.text)}</div></div>`;
    }
  }
}

/** Draws the thread; prepended: an earlier page went on top, so what the user was looking at stays put. */
function paintThread(root: HTMLElement, prepended = false): void {
  const box = root.querySelector<HTMLElement>('.msgs');
  if (!box) return;
  const earlier = thread.more ? `<button class="linkbtn earlier" data-earlier ${thread.loading ? 'disabled' : ''}>Earlier messages</button>` : '';
  // The find state's transcript hits show as cards among the items, and go with it (search spec 5.6)
  const html = earlier + cards(thread.items, thread.more).map((i) => ('key' in i ? txCard(i) : itemHtml(i, snapshot()))).join('');
  if (html !== thread.html || !box.childElementCount) {
    const atEnd = !thread.html || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const fromBottom = box.scrollHeight - box.scrollTop;
    thread.html = html;
    box.innerHTML = html;
    marked = null;
    if (prepended) box.scrollTop = box.scrollHeight - fromBottom;
    else if (atEnd) box.scrollTop = box.scrollHeight;
  }
  paintFind(root, box);
  const sum = root.querySelector<HTMLElement>('.sumpin'), s = snapshot().sessions.find((x) => x.id === thread.id);
  if (sum && s) draw(sum, summaryPanel(s, thread.items)); // after the thread, for its "new since"
  if (!flash) return;
  if (flash.sessionId !== thread.id) return void (flash = null); // a target in a session no longer shown
  const at = pageTarget(flash, thread.items, thread.more);
  if (at === 'older') return loadEarlier(root);
  if (at === 'wait') return;
  const id = flash.el ?? (flash.id && `msg-${flash.id}`), el = at === 'here' && id ? box.querySelector(`#${CSS.escape(id)}`) : null;
  flash = null;
  if (!el) return;
  el.classList.add('flash');
  el.scrollIntoView({ block: 'center' });
}

/** The find bar in the .find slot (between the pins and the messages), and the marks. */
function paintFind(root: HTMLElement, box: HTMLElement): void {
  const slot = root.querySelector<HTMLElement>('.find'), s = snapshot().sessions.find((x) => x.id === thread.id);
  const html = s ? findBar(s) : '';
  if (slot && html !== bar) {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.find [data-find]')?.dataset.find;
    bar = html;
    slot.innerHTML = html;
    if (focused) slot.querySelector<HTMLElement>(`[data-find="${focused}"]`)?.focus(); // ‹ › keep focus as the count changes
  }
  // Re-marked only when the messages were redrawn or the find changed: re-marking moves text nodes, losing a selection
  const key = findKey();
  if (key !== marked) {
    markThread(box);
    marked = key;
  }
  markCurrent(box);
}

/** Puts the page just older than the oldest loaded item on top. */
function loadEarlier(root: HTMLElement): void {
  const { id } = thread, first = thread.items[0]?.id;
  if (thread.loading || !first) return;
  thread.loading = true;
  paintThread(root);
  void window.inbox.getThread(id, first).then((older) => {
    if (thread.id !== id || thread.items[0]?.id !== first) return; // moved on, or the thread was replaced
    thread.items = [...older, ...thread.items];
    thread.more = older.length >= THREAD_PAGE;
  }).catch(console.error).finally(() => {
    if (thread.id !== id) return;
    thread.loading = false;
    paintThread(root, true);
  });
}

const drawn = new WeakMap<Element, string>();

/**
 * Redraws a slot (the header, the status card) only when its HTML changed, so focus and scroll inside it survive
 * Snapshots. A redraw replaces its buttons: keyboard focus goes to the replacement with the same first data-*
 * attribute, and a tooltip showing follows its element.
 */
function draw(el: HTMLElement, html: string): void {
  if (drawn.get(el) === html) return;
  const a = document.activeElement, key = a && el.contains(a) ? [...a.attributes].find((x) => x.name.startsWith('data-')) : undefined;
  const tid = tipId();
  drawn.set(el, html);
  el.innerHTML = html;
  if (key) el.querySelector<HTMLElement>(`[${key.name}="${CSS.escape(key.value)}"]`)?.focus();
  syncTip(el, tid);
}

registerView('session', (root, v) => {
  if (v.kind !== 'session') return;
  const snap = snapshot(), s = snap.sessions.find((x) => x.id === v.id);
  if (!s) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">This session is gone</span></div></div>`;
    return;
  }
  // A removed session (opened from search) says so, with Restore in place of Remove (search spec 5.6)
  const gone = `<span class="srch"><span class="tag rm">Removed</span> <button class="restore" data-restore="${esc(s.id)}">Restore</button></span>`;
  const head = `<span class="dot ${s.status === 'busy' ? 'busy' : 'idle'}"></span><div class="ttl"><span class="nrow"><span class="name">${esc(s.name)}</span>${onMachine(s)}</span><span class="path mono">${esc(home(s.cwd))}</span></div>${via(s)}${askIcon(s, 'head')}${summaryBtn(s)}${bell(s)}${removed(s) ? gone : headTrash(s)}${gear(s)}`;
  if (v.tab !== 'thread') {
    // A review tab (prototype marker 18); a review that's gone or moved off this session goes where it is now.
    const r = snap.reviews.find((x) => x.id === v.tab);
    if (r?.sessionId !== s.id) queueMicrotask(() => navigate(r ? { kind: 'review', id: r.id } : { ...v, tab: 'thread' }));
    else paint(root, `<div class="head">${head}</div><div class="tabs">${reviewTabs(s, v.tab)}</div>${reviewFrame(r)}`);
    return;
  }
  if (!findState()) clearFind(false); // moved here other than by openHit: the find state was another session's
  if (!root.querySelector('.msgs')) {
    root.innerHTML = `<div class="head"></div><div class="tabs"></div><div class="sumpin"></div><div class="pins"><div class="stpin"></div><div class="apins"></div></div><div class="find srch"></div><div class="msgs" id="msgs"></div><div class="compose"></div>`;
    bar = null;
    const same = thread.id === s.id;
    thread = { id: s.id, snap: null, items: same ? thread.items : [], html: '', more: same && thread.more, loading: false };
  }
  draw(root.querySelector('.head')!, head);
  root.querySelector('.tabs')!.innerHTML = reviewTabs(s, 'thread');
  draw(root.querySelector<HTMLElement>('.pins .stpin')!, pinnedCard(s)); // the status card, under the header (spec 5.4)
  renderPins(root.querySelector<HTMLElement>('.pins .apins')!, s);
  renderComposer(root.querySelector('.compose')!, s);
  if (thread.snap !== snap) {
    thread.snap = snap;
    void window.inbox.getThread(s.id).then((items) => {
      if (thread.id !== s.id || thread.snap !== snap) return; // a newer fetch is on its way
      // Keep the earlier pages the newest page still joins onto; otherwise the newest page alone.
      const at = items.length ? thread.items.findIndex((x) => x.id === items[0].id) : -1;
      if (at > 0) thread.items = [...thread.items.slice(0, at), ...items];
      else [thread.items, thread.more] = [items, items.length >= THREAD_PAGE];
      paintThread(root);
    }).catch(console.error); // keeps the last thread; the next Snapshot retries
  }
  paintThread(root);
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.main button');
  if (b?.dataset.earlier !== undefined) {
    const root = b?.closest<HTMLElement>('.msgs')?.parentElement;
    if (root) loadEarlier(root);
  } else if (b?.dataset.todo) void window.inbox.toggleTodo(b.dataset.todo).catch(console.error);
  else if (b?.dataset.save) void window.inbox.saveAnswer(b.dataset.save).catch(console.error);
  else if (b?.dataset.reopen) void execute('asks.reopen', { askId: b.dataset.reopen });
  else if (b?.dataset.bell) void window.inbox.showAgentMenu(b.dataset.bell, 'notify').catch(console.error);
  else if (b?.dataset.claude) void execute('claude.editProjectSettings', { id: b.dataset.claude });
});
