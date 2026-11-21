// One floating panel (spec 6.9, prototype marker 26), ported from the prototype's renderBanners.
// Main passes what to show in the `n` query parameter and does every action, via window.panel.
import './styles.css';
import type { PanelApi, PanelView } from '../shared/ipc';
import type { NotifyEvent, SendResult } from '../shared/types';
import { esc } from './format';
import { renderInline } from './markdown';

declare global {
  interface Window {
    panel: PanelApi;
  }
}

const APPICON = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M3 11l2-6h10l2 6v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 11h4l1 2h4l1-2h4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
const SENT_MS = 2500; // the confirmation stays this long, then the panel closes

const WHAT: Record<NotifyEvent, (t: string) => string> = {
  blocked: (t) => `${t} is blocked on you`,
  'went-ahead': (t) => `${t} asked and went ahead`,
  update: (t) => `${t} sent the update you asked for`,
  reminder: (t) => `Still waiting: ${t}`,
  failed: (t) => `${t}: an agent failed`,
  machine: (t) => `${t} needs attention`,
  'turn-finished': (t) => `${t} finished its turn`
};

const v = JSON.parse(new URLSearchParams(location.search).get('n') ?? '{}') as PanelView;
let mode: 'acts' | 'replying' | 'sent' = 'acts';
let held: string | null = null;
let sent = '';
let counting = v.closeMs !== null;

function acts(): string {
  if (mode === 'sent') return `<div class="sent">${esc(sent)}</div>`;
  const note = held ? `<div class="held">Not sent: ${esc(held)}</div>` : '';
  if (mode === 'replying')
    return `${note}<form class="nform"><textarea aria-label="Reply to ${esc(v.title)}" placeholder="Reply to ${esc(v.title)}…" autocomplete="off" rows="1"></textarea><button class="chip pri" type="submit">Send</button></form>`;
  const answers = v.askId ? v.options.slice(0, 2).map((o, i) => `<button class="chip" data-answer="${i}">${esc(o)}</button>`).join('') : '';
  const session = v.sessionId
    ? `<button class="chip" data-act="reply">Reply</button><button class="chip ghost" data-act="open">Open</button><button class="chip ghost" data-act="terminal">Show in terminal</button>`
    : v.event === 'machine'
      ? `<button class="chip ghost" data-act="open">Open</button>` // signed out, it opens Sign in to AWS (spec 6.8)
      : '';
  return `${note}<div class="acts">${answers}${session}</div>`;
}

function render(): void {
  document.body.innerHTML = `<div class="ntf" role="status"><span class="ic">${APPICON}</span>
    <div class="top"><span>Switchboard</span><span>now</span><button type="button" class="icon-x x" data-act="dismiss" aria-label="Dismiss notification">×</button></div>
    <div class="tt">${esc(WHAT[v.event]?.(v.title) ?? v.title)}</div><div class="bd">${renderInline(v.body)}</div>${acts()}
    ${counting ? `<div class="countdown" style="animation-duration:${v.closeMs}ms"></div>` : ''}</div>`;
  const form = document.querySelector<HTMLFormElement>('.nform');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = document.querySelector<HTMLTextAreaElement>('.nform textarea')!.value;
    if (text.trim()) void answered(text, window.panel.act({ kind: 'send', text }));
  });
  // Ruling 28: Enter sends, Shift+Enter adds newline, textarea grows up to 6 lines
  const textarea = document.querySelector<HTMLTextAreaElement>('.nform textarea');
  textarea?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form?.dispatchEvent(new Event('submit'));
    }
  });
  textarea?.addEventListener('input', (e) => {
    const ta = e.target as HTMLTextAreaElement;
    ta.rows = 1; // Reset to measure
    const lines = Math.min(6, Math.max(1, ta.value.split('\n').length));
    ta.rows = lines;
  });
}

async function answered(text: string, r: Promise<SendResult | void>): Promise<void> {
  let res: SendResult | void;
  try {
    res = await r;
  } catch (err) {
    res = { ok: false, held: 'error', detail: String(err) };
  }
  if (res && !res.ok) {
    held = res.detail; // spec 6.5: a held answer is never sent later on its own; say why
    const draft = document.querySelector<HTMLTextAreaElement>('.nform textarea')?.value;
    render();
    const input = document.querySelector<HTMLTextAreaElement>('.nform textarea');
    if (input && draft !== undefined) {
      input.value = draft;
      input.focus();
    }
    return;
  }
  mode = 'sent';
  sent = `Sent "${text}" to ${v.title}`;
  render();
  setTimeout(() => void window.panel.act({ kind: 'dismiss' }), SENT_MS);
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('button');
  if (!b) return;
  if (b.dataset.answer !== undefined) {
    const i = Number(b.dataset.answer);
    void answered(v.options[i]!, window.panel.act({ kind: 'answer', i }));
  } else if (b.dataset.act === 'reply') {
    mode = 'replying';
    counting = false; // main holds the auto-close too
    render();
    void window.panel.act({ kind: 'reply' }).then(() => document.querySelector<HTMLTextAreaElement>('.nform textarea')?.focus());
  } else if (b.dataset.act === 'open' || b.dataset.act === 'terminal' || b.dataset.act === 'dismiss') {
    void window.panel.act({ kind: b.dataset.act });
  }
});

render();
// The window fits the card, whatever it holds now (body padding leaves room for the shadow).
new ResizeObserver(() => void window.panel.act({ kind: 'height', px: document.body.getBoundingClientRect().height })).observe(document.body);
