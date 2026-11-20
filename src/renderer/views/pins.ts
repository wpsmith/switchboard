// A session's open asks, pinned above its thread (prototype marker 12), ported from renderMain's pins.
import type { Session } from '../../shared/types';
import { clock, esc, minsSince } from '../format';
import { canSend, navigate, snapshot } from '../router';
import { replyTo, showHeld } from './composer';

const TODO_OFF = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 5.4v5.2M5.4 8h5.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
const TODO_ON = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor"/><path d="M5.2 8.2l1.9 1.9 3.8-4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** The to-do icon (prototype marker 14) for a thread item; thread.ts handles its clicks. */
export function todoBtn(itemId: string): string {
  const on = snapshot().todos.some((t) => t.itemId === itemId && !t.done);
  const tip = on ? 'On your to-do list. Click to remove' : 'Add to your to-do list';
  return `<button type="button" class="tdbtn ${on ? 'on' : ''}" data-todo="${esc(itemId)}" aria-pressed="${on}" aria-label="${tip}" title="${tip}">${on ? TODO_ON : TODO_OFF}</button>`;
}

let flash: string | null = null;

/** Highlights this ask the next time its session is drawn. */
export const flashAsk = (askId: string): void => {
  flash = askId;
};

export function renderPins(el: HTMLElement, s: Session): void {
  const snap = snapshot(), can = canSend(s) ? '' : 'disabled';
  const asks = snap.asks.filter((a) => a.sessionId === s.id && a.state === 'open').sort((x, y) => x.since - y.since);
  el.innerHTML = asks
    .map((a) => {
      const review = a.kind === 'review' ? snap.reviews.find((r) => r.sessionId === s.id && r.listening) : undefined;
      return `<div class="ask ${minsSince(a.since) >= 60 ? 'l' : ''} ${flash === a.id ? 'flash' : ''}" id="pin-${esc(a.id)}">
      <div class="lbl">Waiting on you ${clock(a.since)}</div>
      <div><span class="q">${esc(a.question)}</span> <span class="ctx">${esc(a.context)}</span></div>
      <div class="acts">${review ? `<button class="chip pri" data-openrv="${esc(review.id)}">Open review</button>` : ''}
        ${a.options.map((o, i) => `<button class="chip ${i === 0 ? 'pri' : ''}" data-answer="${esc(a.id)}" data-i="${i}" ${can}>${esc(o)}</button>`).join('')}
        ${a.kind === 'review' ? '' : `<button class="chip ghost" data-replyto="${esc(a.id)}" ${can}>Answer in thread</button>`}
        <button class="chip ghost" data-dismiss="${esc(a.id)}">Mark handled</button>
        ${a.itemId ? todoBtn(a.itemId) : ''}
      </div></div>`;
    })
    .join('');
  if (flash) {
    el.querySelector(`#pin-${CSS.escape(flash)}`)?.scrollIntoView({ block: 'nearest' });
    flash = null;
  }
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.pins button');
  if (!b || b.dataset.todo) return;
  const snap = snapshot();
  const { answer, replyto, dismiss, openrv } = b.dataset;
  if (answer) {
    const a = snap.asks.find((x) => x.id === answer);
    if (!a?.sessionId) return;
    const i = Number(b.dataset.i);
    // Text asks are answered by typing the option; menus (question, permission, trust prompts) by key presses.
    const sent = a.kind === 'text' ? window.inbox.send(a.sessionId, a.options[i]!, a.id) : window.inbox.answerOption(a.id, i);
    b.disabled = true;
    void sent
      .then((r) => (r.ok ? undefined : showHeld(r.detail)))
      .catch((err: unknown) => showHeld(String(err)))
      .finally(() => (b.disabled = false));
  } else if (replyto) replyTo(replyto);
  else if (dismiss) void window.inbox.markHandled(dismiss).catch(console.error);
  else if (openrv) {
    const a = snap.reviews.find((r) => r.id === openrv);
    if (a?.sessionId) navigate({ kind: 'session', id: a.sessionId, tab: a.id });
  }
});
