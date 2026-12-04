// One floating panel (spec 6.9, prototype marker 26), ported from the prototype's renderBanners.
// Main passes what to show in the `n` query parameter and does every action, via window.panel.
import './styles.css';
import { DECK_EDGES, type DeckView, type PanelApi, type PanelView } from '../shared/ipc';
import type { NotifyEvent, SendResult } from '../shared/types';
import { clock, esc } from './format';
import { NOTIFY_LABEL } from '../shared/notify';
import { renderInline } from './markdown';
// The app icon drawn for 16 and 32 px (build/icon-small.svg): crisp at any scale, Retina included.
import icon from '../../build/icon-small.svg';

declare global {
  interface Window {
    panel: PanelApi;
  }
}

const MINIMIZE = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const EXPAND = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 7.5l3-3 3 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// A bell with a "z": the snooze menu (notification rules spec 6).
const SNOOZE = '<svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true"><path d="M7 1.8a3.4 3.4 0 0 0-3.4 3.4v2.3L2.5 9.6h9L10.4 7.5V5.2A3.4 3.4 0 0 0 7 1.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M5.6 11.3a1.5 1.5 0 0 0 2.8 0" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10 1.6h2.6L10 4.6h2.6" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
const PAUSE = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const PLAY = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3.5 2.3v7.4L9.6 6z" fill="currentColor"/></svg>';
const SENT_MS = 2500; // the confirmation stays this long, then the panel closes

const WHAT: Record<NotifyEvent, (t: string) => string> = {
  blocked: (t) => `${t} is blocked on you`,
  'went-ahead': (t) => `${t} asked and went ahead`,
  update: (t) => `${t} sent the update you asked for`,
  reminder: (t) => `Still waiting: ${t}`,
  failed: (t) => `${t}: an agent failed`,
  machine: (t) => `${t} needs attention`,
  'turn-finished': (t) => `${t} finished its turn`,
  'not-sent': (t) => `A message to ${t} wasn't sent`,
  info: (t) => t
};

const v = JSON.parse(new URLSearchParams(location.search).get('n') ?? '{}') as PanelView;
let deck: DeckView = { behind: 0, less: false, hidden: false }; // its part in the deck (spec 6.9), as main says
let mode: 'acts' | 'replying' | 'sent' = 'acts';
let held: string | null = null;
let sent = '';
let counting = v.closeMs !== null;
let minimized = false; // only panels that stay can be (spec 6.9, Minimize)
let paused = false; // main says so while the pointer is over the panel (spec 6.9, Hover pauses), or it's pinned
let pinned = false; // the pause button is on: main keeps it open until it's pressed again
let draft: string | undefined; // a half-typed reply, kept across minimizing
// ponytail: the panel opens as its ask arrives, so its clock counts from here; PanelView has no ask time.
const opened = Date.now();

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

// The card, and round it the deck's parts: Show less above the open deck's newest card, the edges of the cards
// behind the shut deck's top card under it. Each has its own slot, so a deck change never redraws the card.
document.body.innerHTML = '<div class="deckbar"></div><div class="card"></div><div class="edges"></div>';
const slot = (c: string) => document.querySelector<HTMLElement>(`body > .${c}`)!;

/** The deck's parts round the card, from `deck`. */
function chrome(): void {
  document.documentElement.toggleAttribute('data-hidden', deck.hidden); // behind the top card (tests read it)
  slot('deckbar').innerHTML = deck.less ? '<button type="button" class="chip less" data-act="deck-less">Show less</button>' : '';
  slot('edges').innerHTML = '<div class="edge" data-act="deck-open"></div>'.repeat(Math.min(deck.behind, DECK_EDGES));
  const n = document.querySelector('.deckn');
  if (n)
    n.innerHTML = deck.behind
      ? `<button type="button" class="count" data-act="deck-open" aria-label="Show ${deck.behind} more ${deck.behind === 1 ? 'notification' : 'notifications'}">+${deck.behind}</button>`
      : '';
  document.body.classList.toggle('decktop', deck.behind > 0);
}

/** The pause button, in the header of a panel that closes by itself; play while it's paused. */
function pauseButton(): string {
  const label = pinned ? 'Resume closing' : 'Pause closing';
  return `<button type="button" class="icon-x pz" data-act="pause" aria-pressed="${pinned}" aria-label="${label}" title="${label}">${pinned ? PLAY : PAUSE}</button>`;
}

/** The countdown bar stops or runs. */
function bar(stopped: boolean): void {
  paused = stopped;
  document.querySelector<HTMLElement>('.countdown')?.style.setProperty('animation-play-state', paused ? 'paused' : 'running');
}

function render(): void {
  const card = slot('card');
  const what = esc(v.heading ?? WHAT[v.event]?.(v.title) ?? v.title);
  const x = `<button type="button" class="icon-x x" data-act="dismiss" aria-label="Dismiss notification">×</button>`;
  const zz = `<button type="button" class="icon-x zz" data-act="snooze" aria-label="Snooze notifications" title="Snooze…">${SNOOZE}</button>`;
  const dot = `<span class="tdot t-${esc(v.event)}" aria-hidden="true"></span>`;
  if (minimized) {
    card.innerHTML = `<div class="ntf min" role="status">${dot}<span class="tt">${what}</span>${clock(opened)}<span class="deckn"></span>
      <button type="button" class="icon-x" data-act="expand" aria-label="Expand notification">${EXPAND}</button>${x}</div>`;
    chrome();
    return;
  }
  const mz = v.closeMs === null ? `<button type="button" class="icon-x mz" data-act="minimize" aria-label="Minimize notification">${MINIMIZE}</button>` : '';
  card.innerHTML = `<div class="ntf" role="status"><img class="nic" src="${icon}" width="32" height="32" alt="">
    <div class="top"><span class="app">Switchboard</span>${dot}<span class="tname">${esc(NOTIFY_LABEL[v.event] ?? '')}</span><span class="when">now</span><span class="deckn"></span>${counting ? pauseButton() : ''}${zz}${mz}${x}</div>
    <div class="tt">${what}</div>${v.subtitle ? `<div class="sub">${esc(v.subtitle)}</div>` : ''}<div class="bd">${renderInline(v.body)}</div>${acts()}
    ${counting ? `<div class="countdown" style="animation-duration:${v.closeMs}ms;animation-play-state:${paused ? 'paused' : 'running'}"></div>` : ''}</div>`;
  chrome();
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
  if (res && !res.ok && !res.resend) {
    held = res.detail; // held, and not waiting to be resent (send.autoResend): say why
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
  sent = res && !res.ok ? res.detail : `Sent "${text}" to ${v.title}`; // waiting to be resent: says so
  render();
  setTimeout(() => void window.panel.act({ kind: 'dismiss' }), SENT_MS);
}

document.addEventListener('click', (e) => {
  const t = e.target as Element;
  const deckAct = t.closest<HTMLElement>('[data-act^="deck-"]')?.dataset.act;
  if (deckAct) return void window.panel.act({ kind: 'deck', open: deckAct === 'deck-open' });
  const b = t.closest<HTMLButtonElement>('button');
  if (!b) {
    // Clicking the shut deck's top card opens the deck, as in Notification Center; its buttons, reply box and links act as usual.
    if (deck.behind && t.closest('.ntf') && !t.closest('a, form, textarea')) return void window.panel.act({ kind: 'deck', open: true });
    if (t.closest('.ntf.min')) expand(); // clicking the line expands it
    return;
  }
  if (b.dataset.act === 'minimize') {
    draft = document.querySelector<HTMLTextAreaElement>('.nform textarea')?.value;
    minimized = true;
    render();
  } else if (b.dataset.act === 'expand') {
    expand();
  } else if (b.dataset.answer !== undefined) {
    const i = Number(b.dataset.answer);
    void answered(v.options[i]!, window.panel.act({ kind: 'answer', i }));
  } else if (b.dataset.act === 'reply') {
    mode = 'replying';
    counting = false; // main holds the auto-close too
    render();
    void window.panel.act({ kind: 'reply' }).then(() => document.querySelector<HTMLTextAreaElement>('.nform textarea')?.focus());
  } else if (b.dataset.act === 'pause') {
    pinned = !pinned;
    if (pinned) bar(true); // at once; main says so too. Resumed, the bar runs again when main says, once the pointer leaves.
    b.outerHTML = pauseButton(); // in place: a redraw would restart the bar
    void window.panel.act({ kind: 'pause', on: pinned });
  } else if (b.dataset.act === 'snooze') {
    void window.panel.act({ kind: 'snooze' });
  } else if (b.dataset.act === 'open' || b.dataset.act === 'terminal' || b.dataset.act === 'dismiss') {
    void window.panel.act({ kind: b.dataset.act });
  }
});

function expand(): void {
  minimized = false;
  render();
  const input = document.querySelector<HTMLTextAreaElement>('.nform textarea');
  if (input && draft !== undefined) input.value = draft;
}

window.panel.onState((s) => {
  if (typeof s === 'object' && 'heading' in s) {
    // The model's title, late: in place, keeping a half-typed reply.
    const typed = document.querySelector<HTMLTextAreaElement>('.nform textarea')?.value;
    Object.assign(v, { heading: s.heading, subtitle: s.subtitle });
    render();
    const input = document.querySelector<HTMLTextAreaElement>('.nform textarea');
    if (input && typed !== undefined) input.value = typed;
    return;
  }
  if (typeof s === 'object') {
    deck = s.deck;
    chrome();
    return;
  }
  bar(s === 'paused');
});
// The minimized line's clock keeps time.
setInterval(() => {
  const c = document.querySelector('.ntf.min .clock');
  if (c) c.outerHTML = clock(opened);
}, 30_000);

render();
// The window fits the card, whatever it holds now, plus the body padding (PANEL_INSET in main) for its shadow.
new ResizeObserver(() => void window.panel.act({ kind: 'height', px: document.body.getBoundingClientRect().height })).observe(document.body);
