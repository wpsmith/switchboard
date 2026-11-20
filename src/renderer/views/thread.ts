// A session's pane: header, pinned asks, thread and composer (prototype markers 11-16), ported from renderMain.
import type { Session, Snapshot, ThreadItem } from '../../shared/types';
import { esc, hhmm } from '../format';
import { machineOf, online, registerView, snapshot, STATE_WORD } from '../router';
import { renderComposer } from './composer';
import { renderPins, todoBtn } from './pins';

// The thread shown, refetched whenever a new Snapshot arrives (the store changed).
let thread: { id: string; snap: Snapshot | null; items: ThreadItem[]; html: string } = { id: '', snap: null, items: [], html: '' };

const home = (p: string): string => p.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

function via(s: Session): string {
  const M = machineOf(s);
  if (!online(s)) return `<span class="via off">${esc(M?.label ?? s.machine)} is ${M ? STATE_WORD[M.state] : 'unknown'}</span>`;
  if (s.target.kind === 'none') return `<span class="via off">Not in tmux or herdr</span>`;
  const remote = s.machine !== 'local' ? ', over SSH' : '';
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
      return ''; // the review card comes with reviews (T26)
    case 'user':
      return `<div class="m me"><div class="meta"><span>You, ${hhmm(i.ts)}</span></div><div class="txt">${esc(i.text)}</div></div>`;
    case 'agent': {
      const a = snap.asks.find((x) => x.itemId === i.id);
      const tag = !a
        ? ''
        : a.state === 'open'
          ? `<span class="tag open">Waiting on you</span>`
          : a.state === 'answered-in-terminal'
            ? `<span class="tag done">Answered in terminal</span><button class="linkbtn" data-reopen="${esc(a.id)}">Reopen</button>`
            : `<span class="tag done">${a.state === 'handled' ? 'Handled' : 'Answered'}</span>`;
      return `<div class="m ${a ? 'asked' : ''} ${a && a.state !== 'open' ? 'done' : ''}" id="msg-${esc(i.id)}"><div class="meta"><span>Claude, ${hhmm(i.ts)}</span>${tag}${todoBtn(i.id)}</div><div class="txt">${esc(i.text)}</div></div>`;
    }
  }
}

function paintThread(root: HTMLElement): void {
  const box = root.querySelector<HTMLElement>('.msgs');
  if (!box) return;
  const html = thread.items.map((i) => itemHtml(i, snapshot())).join('');
  if (html === thread.html && box.childElementCount) return;
  const atEnd = !thread.html || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  thread.html = html;
  box.innerHTML = html;
  if (atEnd) box.scrollTop = box.scrollHeight;
}

registerView('session', (root, v) => {
  if (v.kind !== 'session') return;
  const snap = snapshot(), s = snap.sessions.find((x) => x.id === v.id);
  if (!s) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">This session is gone</span></div></div>`;
    return;
  }
  if (!root.querySelector('.msgs')) {
    root.innerHTML = `<div class="head"></div><div class="tabs"></div><div class="pins"></div><div class="msgs" id="msgs"></div><div class="compose"></div>`;
    thread = { id: s.id, snap: null, items: thread.id === s.id ? thread.items : [], html: '' };
  }
  root.querySelector('.head')!.innerHTML = `<span class="dot ${s.status === 'busy' ? 'busy' : 'idle'}"></span><div class="ttl"><span class="name">${esc(s.name)}</span><span class="path mono">${esc(home(s.cwd))}</span></div>${via(s)}`;
  renderPins(root.querySelector('.pins')!, s);
  renderComposer(root.querySelector('.compose')!, s);
  if (thread.snap !== snap) {
    thread.snap = snap;
    void window.inbox.getThread(s.id).then((items) => {
      if (thread.id !== s.id || thread.snap !== snap) return; // a newer fetch is on its way
      thread.items = items;
      paintThread(root);
    }).catch(console.error); // keeps the last thread; the next Snapshot retries
  }
  paintThread(root);
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.main button');
  if (b?.dataset.todo) void window.inbox.toggleTodo(b.dataset.todo).catch(console.error);
  else if (b?.dataset.reopen) void window.inbox.reopen(b.dataset.reopen).catch(console.error);
});
