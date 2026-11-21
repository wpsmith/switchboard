// Lavish reviews in the window (spec 6.7, prototype markers 9, 17-19): the review card in a thread, a
// session's review tabs, the review frame with its web view, and the view for a review with no session.
import type { Review, Session, ThreadItem } from '../../shared/types';
import { esc, home } from '../format';
import { canSend, currentView, navigate, refresh, registerView, snapshot } from '../router';
import { todoBtn } from './pins';

const FLAGS = '--dangerously-skip-permissions --verbose --chrome';
// As the prototype shows it: a leading ~ stays unquoted so the shell expands it.
const shq = (v: string): string => (v.startsWith('~/') ? `~/${shq(v.slice(2))}` : `'${v.replace(/'/g, `'\\''`)}'`);

/** The last relay or relaunch outcome, shown in that review's bottom bar. */
let note: { id: string; text: string } | null = null;

const reviewOf = (id: string | undefined): Review | undefined => snapshot().reviews.find((r) => r.id === id);
const sessionOf = (r: Review): Session | undefined => snapshot().sessions.find((s) => s.id === r.sessionId);

function state(r: Review): [string, string] {
  if (r.listening) return ['w', `${sessionOf(r)?.name ?? 'An agent'} is waiting for your notes`];
  if (r.pendingNotes) return ['', `${r.pendingNotes} notes queued, not sent. No agent is listening.`];
  return ['', 'Open, no notes yet'];
}

/** Prototype marker 19: where the agent opened the review. */
export function reviewCard(i: ThreadItem): string {
  const r = reviewOf(i.reviewId);
  const [cls, st] = r ? state(r) : ['', 'Ended'];
  const open = r ? `<button class="chip ${r.listening ? 'pri' : ''}" data-openrv="${esc(r.id)}">Open review</button>` : '';
  return `<div class="rvcard" id="msg-${esc(i.id)}"><div class="thumb"><i></i><i></i><i></i></div><div class="info"><b>Opened a review: ${esc(r?.title ?? i.text)}</b>${r ? `<span class="mono">${esc(home(r.file))}</span>` : ''}<span class="st ${cls}">${esc(st)}</span> ${todoBtn(i.id)}</div>${open}</div>`;
}

/** Prototype marker 17: only for sessions with reviews, a Thread tab plus one per review; the pip means an agent is waiting. */
export function reviewTabs(s: Session, tab: string): string {
  const rvs = snapshot().reviews.filter((r) => r.sessionId === s.id);
  if (!rvs.length) return '';
  return `<button class="tab ${tab === 'thread' ? 'on' : ''}" data-tab="thread">Thread</button>` +
    rvs.map((r) => `<button class="tab ${tab === r.id ? 'on' : ''}" data-tab="${esc(r.id)}">${r.listening ? '<span class="pip"></span>' : ''}Review: ${esc(r.title)}</button>`).join('');
}

/** Prototype marker 18. The `.rv-page` box is where main lays the web view. */
export function reviewFrame(r: Review): string {
  const s = sessionOf(r), [cls, st] = state(r);
  let end = '';
  if (r.pendingNotes && s && canSend(s)) end += `<button class="chip pri" data-relay="${esc(r.id)}">Send the ${r.pendingNotes} notes to ${esc(s.name)} as a message</button>`;
  if (!s && r.lastSessionUuid) end += `<button class="chip pri" data-relaunch="${esc(r.id)}">Relaunch the session that made it</button>`;
  if (!s) end += `<button class="chip ghost" data-endrv="${esc(r.id)}">End review</button>`;
  let foot = `<span class="${cls ? 'st w' : ''}">${esc(st)}</span>${note?.id === r.id ? `<span class="rv-msg">${esc(note.text)}</span>` : ''}<span class="end">${end}</span>`;
  if (!s && r.lastSessionUuid) {
    const short = r.lastSessionUuid.slice(0, 8), dir = r.lastSessionCwd && home(r.lastSessionCwd);
    foot += `<span class="made">Made by session ${esc(short)}${dir ? ` in <span class="mono">${esc(dir)}</span>` : ''}. Relaunching resumes that conversation in tmux${dir ? ':' : '.'}</span>`;
    if (dir) foot += `<pre>${esc(`tmux new-session -d -s resume-${short} -c ${shq(dir)} \\\n  claude ${FLAGS} --resume ${r.lastSessionUuid}`)}</pre>`;
  }
  return `<div class="rv"><div class="rv-bar"><b>${esc(r.title)}</b><span class="mono">${esc(home(r.file))}</span><span class="end"><button class="linkbtn" type="button" data-browser="${esc(r.id)}">Open in browser</button></span></div>
    <div class="rv-page" data-rv="${esc(r.id)}"></div><div class="rv-foot">${foot}</div></div>`;
}

const painted = new WeakMap<HTMLElement, string>();
/** Redraws only when the markup changed, so a Snapshot doesn't rebuild the buttons under the pointer. */
export function paint(root: HTMLElement, html: string): void {
  if (painted.get(root) === html && root.firstChild) return;
  painted.set(root, html);
  root.innerHTML = html;
}

// Prototype marker 9: a review whose session isn't running.
registerView('review', (root, v) => {
  if (v.kind !== 'review') return;
  const r = reviewOf(v.id);
  if (r?.sessionId) {
    queueMicrotask(() => navigate({ kind: 'session', id: r.sessionId!, tab: r.id })); // relaunched: it moved under its session
    return;
  }
  paint(root, r
    ? `<div class="head"><div class="ttl"><span class="name">Review</span><span class="path mono">${esc(home(r.file))}</span></div><span class="via off">${r.lastSessionUuid ? "Its session isn't running" : 'No session found for this review'}</span></div><div class="tabs"></div>${reviewFrame(r)}`
    : `<div class="head"><div class="ttl"><span class="name">This review has ended</span></div></div>`);
});

// --- the web view: main lays it over `.rv-page`, and closes it when that box goes or a dialog covers it ---

let shown = '';
export function syncView(): void {
  const page = document.querySelector<HTMLElement>('#main .rv-page');
  if (!page?.dataset.rv || document.querySelector('dialog[open]')) {
    if (shown) void window.inbox.hideReview().catch(console.error);
    shown = '';
    return;
  }
  const b = page.getBoundingClientRect();
  const bounds = { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  const key = JSON.stringify([page.dataset.rv, bounds]);
  if (key === shown) return;
  shown = key;
  void window.inbox.showReview(page.dataset.rv, bounds).catch(console.error);
}
new MutationObserver(syncView).observe(document.getElementById('main')!, { childList: true, subtree: true });
window.addEventListener('resize', syncView);

/** Spec 6.7: "The app asks the user before doing it", because the poll uses the notes up. */
function confirmRelay(r: Review, s: Session): void {
  const d = document.createElement('dialog');
  d.className = 'confirm';
  d.setAttribute('aria-labelledby', 'confirm-ttl');
  d.innerHTML = `<form method="dialog"><h3 id="confirm-ttl">Send the ${r.pendingNotes} notes to ${esc(s.name)}?</h3>
    <p>The app collects them from Lavish and types them into ${esc(s.name)} as one message. Lavish hands notes over only once, so they leave the review.</p>
    <div class="acts"><button class="chip ghost" value="cancel">Cancel</button><button class="chip pri" value="send">Send the ${r.pendingNotes} notes</button></div></form>`;
  d.addEventListener('close', () => {
    d.remove();
    syncView();
    if (d.returnValue !== 'send') return;
    void window.inbox.relayNotes(r.id).then((res) => {
      if (res.ok) return navigate({ kind: 'session', id: s.id, tab: 'thread' }); // the message and its receipt are there
      note = { id: r.id, text: res.detail };
      refresh();
    }).catch((e: unknown) => {
      note = { id: r.id, text: String(e) };
      refresh();
    });
  });
  document.body.append(d);
  d.showModal(); // the first button, Cancel, has focus
  syncView();
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('#main button');
  if (!b) return;
  const v = currentView();
  const { tab, openrv, relay, relaunch, endrv, browser } = b.dataset;
  if (tab && v?.kind === 'session') navigate({ ...v, tab });
  else if (openrv) {
    const r = reviewOf(openrv);
    if (r) navigate(r.sessionId ? { kind: 'session', id: r.sessionId, tab: r.id } : { kind: 'review', id: r.id });
  } else if (relay) {
    const r = reviewOf(relay), s = r && sessionOf(r);
    if (r && s) confirmRelay(r, s);
  } else if (relaunch) {
    b.disabled = true;
    void window.inbox.relaunchForReview(relaunch).then((res) => {
      note = { id: relaunch, text: res.ok ? res.receipt : res.detail };
    }).catch((err: unknown) => {
      note = { id: relaunch, text: String(err) };
    }).finally(refresh);
  } else if (endrv) {
    void window.inbox.endReview(endrv).then(() => {
      const first = snapshot().sessions[0];
      if (first) navigate({ kind: 'session', id: first.id, tab: 'thread' });
    }).catch(console.error);
  } else if (browser) void window.inbox.openReviewInBrowser(browser).catch(console.error);
});
