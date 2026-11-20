// The composer and its read-only states (prototype markers 15, 16), ported from renderMain's compose.
// It is built once per session and mode, so a redraw never wipes a half-typed reply.
import type { Session } from '../../shared/types';
import { esc } from '../format';
import { machineOf, online, snapshot, STATE_WORD } from '../router';

let el: HTMLElement | null = null;
let state = { sessionId: '', replyTo: null as string | null, held: null as string | null };
const current = () => snapshot().sessions.find((x) => x.id === state.sessionId);

export function renderComposer(root: HTMLElement, s: Session): void {
  const M = machineOf(s);
  const mode = !online(s) ? 'offline' : s.target.kind === 'none' ? 'none' : 'ok';
  const key = `${s.id}|${mode}`;
  if (root !== el || root.dataset.key !== key) {
    if (state.sessionId !== s.id) state = { sessionId: s.id, replyTo: null, held: null };
    el = root;
    root.dataset.key = key;
    root.innerHTML =
      mode === 'offline'
        ? `<div class="readonly">${esc(M?.label ?? s.machine)} is ${M ? STATE_WORD[M.state] : 'unknown'}. You can read what came in before it went offline. Replies are off until it reconnects.</div>
       <form class="crow"><textarea disabled placeholder="Can't send while ${esc(M?.label ?? s.machine)} is offline" aria-label="Message ${esc(s.name)}" rows="1"></textarea><button class="send" disabled>Send</button></form>`
        : mode === 'none'
          ? `<div class="readonly">Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here.</div>
       <form class="crow"><textarea disabled placeholder="Can't send to this session" aria-label="Message ${esc(s.name)}" rows="1"></textarea><button class="send" disabled>Send</button></form>`
          : `<div class="replying" hidden></div><div class="held" role="status" hidden></div>
       <form class="crow" id="cform"><textarea id="cin" autocomplete="off" aria-label="Message ${esc(s.name)}" rows="1"></textarea><button class="send" type="submit">Send</button></form>`;
    root.querySelector<HTMLFormElement>('#cform')?.addEventListener('submit', (e) => {
      e.preventDefault();
      void submit(s.id, root);
    });
    // Ruling 28: Enter sends, Shift+Enter adds newline, textarea grows up to 6 lines
    root.querySelector<HTMLTextAreaElement>('#cin')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void submit(s.id, root);
      }
    });
    root.querySelector<HTMLTextAreaElement>('#cin')?.addEventListener('input', (e) => {
      const textarea = e.target as HTMLTextAreaElement;
      textarea.rows = 1; // Reset to measure
      const lines = Math.min(6, Math.max(1, textarea.value.split('\n').length));
      textarea.rows = lines;
    });
  }
  paint(s);
}

async function submit(sessionId: string, root: HTMLElement): Promise<void> {
  const input = root.querySelector<HTMLTextAreaElement>('#cin')!, btn = root.querySelector<HTMLButtonElement>('.send')!;
  const text = input.value;
  if (!text.trim() || btn.disabled) return;
  const askId = state.replyTo;
  btn.disabled = true;
  let held: string | null;
  try {
    const r = askId ? await window.inbox.send(sessionId, text, askId) : await window.inbox.send(sessionId, text);
    held = r.ok ? null : r.detail; // spec 6.5: a held text stays, with the reason, and is never sent later on its own
  } catch (err) {
    held = String(err);
  }
  btn.disabled = false;
  if (state.sessionId !== sessionId || el !== root) return; // moved to another session meanwhile
  state.held = held;
  if (!held) {
    input.value = '';
    input.rows = 1;
    state.replyTo = null;
  }
  const s = current();
  if (s) paint(s);
}

function paint(s: Session): void {
  if (!el) return;
  const ask = state.replyTo ? snapshot().asks.find((a) => a.id === state.replyTo && a.state === 'open') : undefined;
  if (!ask) state.replyTo = null;
  const replying = el.querySelector<HTMLElement>('.replying'), held = el.querySelector<HTMLElement>('.held');
  const input = el.querySelector<HTMLTextAreaElement>('#cin');
  if (!replying || !held || !input) return;
  replying.hidden = !ask;
  replying.innerHTML = ask ? `Replying to: <b>${esc(ask.question)}</b><button class="linkbtn" type="button" data-cancel="1">Cancel</button>` : '';
  held.hidden = !state.held;
  held.textContent = state.held ? `Not sent: ${state.held}` : '';
  input.placeholder = ask ? 'Your answer…' : `Message ${s.name}…`;
}

/** "Answer in thread": the composer replies to this ask until it's sent or cancelled. */
export function replyTo(askId: string): void {
  state.replyTo = askId;
  const s = current();
  if (s) paint(s);
  el?.querySelector<HTMLTextAreaElement>('#cin')?.focus();
}

/** Shows why a send was held (also used by quick answers). */
export function showHeld(detail: string): void {
  state.held = detail;
  const s = current();
  if (s) paint(s);
}

document.addEventListener('click', (e) => {
  if (!(e.target as Element).closest('.compose [data-cancel]')) return;
  state.replyTo = null;
  const s = current();
  if (s) paint(s);
});
