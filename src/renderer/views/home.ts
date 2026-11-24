// The home pane (home feed spec 5.1, 5.2): the main pane whenever no agent is open, in one of three views.
// The view is this pane's state, not a router kind, so the switcher, the title and ⌘1 to ⌘3 redraw in place.
import type { Snapshot } from '../../shared/types';
import { currentView, navigate, refresh, registerView, snapshot } from '../router';
import { home, homePrefs, resetVisit, type Mode } from '../home/state';
import { feedGroups, feedHtml, grow, homeHead, sortToggle } from '../home/cards';
import { dayStarts } from '../home/order';
import { renderOverview } from '../home/overview';
import { removed } from './trash';
import { renderFocus } from '../home/focus';
import { syncTip, tipId } from '../home/tip';

const NAME: Record<Mode, string> = { home: 'Home', overview: 'Overview', focus: 'Focus' };
const COMMAND_MODE: Record<string, Mode> = { 'view.home': 'home', 'view.overview': 'overview', 'view.focus': 'focus' };

const head = (mode: Mode): string => `<div class="head hhead"><span class="name">${NAME[mode]}</span></div>`;

let painted = '';
/**
 * Writes `html` into the pane unless it's what is already there (Review Focus 1). A rewrite keeps every
 * reply box's text, selection and focus, and the feed's scroll.
 */
export function paint(root: HTMLElement, html: string): void {
  if (html === painted && root.firstElementChild) return;
  painted = html;
  const drafts = [...root.querySelectorAll<HTMLTextAreaElement>('textarea[data-for]')].map((t) => ({
    id: t.dataset.for!, value: t.value, start: t.selectionStart, end: t.selectionEnd, focused: t === document.activeElement
  }));
  const top = root.querySelector('.feed')?.scrollTop ?? 0;
  // Focus on a header button or a tile comes back on the redrawn one, found by its tooltip's id.
  const ae = document.activeElement as HTMLElement | null, inside = !!ae && ae !== root && root.contains(ae);
  const tipFocus = inside ? (ae.closest<HTMLElement>('[data-tipid]') ?? ae.querySelector<HTMLElement>('[data-tipid]'))?.dataset.tipid : undefined;
  const tip = tipId();
  root.innerHTML = html;
  if (tipFocus) root.querySelector(`[data-tipid="${CSS.escape(tipFocus)}"]`)?.closest<HTMLElement>('button, [tabindex]')?.focus();
  syncTip(root, tip);
  for (const d of drafts) {
    const t = root.querySelector<HTMLTextAreaElement>(`textarea[data-for="${CSS.escape(d.id)}"]`);
    if (!t) continue;
    t.value = d.value;
    t.setSelectionRange(d.start, d.end);
    grow(t);
    if (d.focused) t.focus();
  }
  const feed = root.querySelector('.feed');
  if (feed) feed.scrollTop = top;
}

/** Fetches today's and yesterday's feed, then redraws. A fetch for an older bound is dropped. */
export function fetchFeed(): void {
  const since = dayStarts(Date.now()).yesterday;
  home.fetchedSince = since;
  window.inbox.getFeed(since).then((entries) => {
    if (since !== home.fetchedSince) return;
    home.entries = entries;
    refresh();
  }, console.error);
}

const feedView = (mode: Mode) => (root: HTMLElement): void =>
  paint(root, `<div class="hpane">${homeHead(NAME[mode], sortToggle())}<div class="feed">${feedHtml(feedGroups())}</div></div>`);

/** Each view's renderer: Home is the feed, Overview adds the tiles, Focus shows one waiting item at a time. */
export const renderers: Record<Mode, (root: HTMLElement) => void> = {
  home: feedView('home'),
  overview: renderOverview,
  focus: renderFocus
};

// Launch opens the remembered view (spec 5.2); read once, from the first Snapshot.
let launched = false;
function launch(): void {
  const snap = snapshot() as Snapshot | null;
  if (launched || !snap) return;
  launched = true;
  home.mode = home.lastFeedMode = homePrefs(snap.settings).view;
}

/** Shows the home pane in `mode`. Home and Overview are remembered; Focus isn't. */
export function showHome(mode: Mode): void {
  launch();
  launched = true; // chosen before the first Snapshot: the choice beats the remembered view
  home.mode = mode;
  if (mode !== 'focus') {
    home.lastFeedMode = mode;
    void window.inbox.updateSettings({ home: { view: mode } }).catch(console.error);
  }
  if (currentView()?.kind === 'home') refresh();
  else navigate({ kind: 'home' });
}

/** The pressed view, while the home pane shows; none while an agent (or anything else) is open. */
export function paintSwitcher(): void {
  const on = currentView()?.kind === 'home';
  for (const b of document.querySelectorAll<HTMLButtonElement>('.views [data-mode]')) b.setAttribute('aria-pressed', String(on && b.dataset.mode === home.mode));
}

/** Runs a home command; runRendererCommand (commands.ts) calls it. False when `id` isn't one. */
export function runHomeCommand(id: string): boolean {
  const mode = COMMAND_MODE[id];
  if (mode) showHome(mode);
  else if (id === 'home.markAllSeen') void window.inbox.updateSettings({ homeSeenAt: Date.now() }).catch(console.error);
  else if (id === 'home.toggleSort') {
    const sortOrder = homePrefs(snapshot().settings).sortOrder === 'oldest' ? 'newest' : 'oldest';
    void window.inbox.updateSettings({ home: { sortOrder } }).catch(console.error);
  } else return false;
  return true;
}

/** No agents: none that aren't removed, and no signed-out machine to sign in to. */
const noAgents = (snap: Snapshot): boolean =>
  snap.sessions.every(removed) && !snap.asks.some((a) => a.kind === 'machine' && a.state === 'open');

// The feed is fetched on entering the pane, after each Snapshot while it shows (at most once a second),
// and when midnight moves the bound (Review Focus 4: the clock tick redraws with no Snapshot).
let fedSnap: Snapshot | null = null;
let feedTimer: ReturnType<typeof setTimeout> | undefined;

registerView('home', (root) => {
  launch();
  const snap = snapshot();
  if (!root.querySelector('.hpane')) {
    resetVisit(); // the router emptied the pane: a new visit
    fetchFeed();
  } else if (dayStarts(Date.now()).yesterday !== home.fetchedSince) fetchFeed();
  else if (snap !== fedSnap && !feedTimer) {
    feedTimer = setTimeout(() => {
      feedTimer = undefined;
      if (currentView()?.kind === 'home') fetchFeed();
    }, 1000);
  }
  fedSnap = snap;
  if (noAgents(snap)) {
    paint(root, `<div class="hpane">${head(home.mode)}<div class="hnone"><p>No agents yet</p><button type="button" class="chip pri" data-hnew>New session</button></div></div>`);
  } else renderers[home.mode](root);
  paintSwitcher();
});

document.querySelector('.bar')?.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.views [data-mode], .bar .title');
  if (b) showHome(b.dataset.mode ? (b.dataset.mode as Mode) : home.lastFeedMode);
});
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest('.hpane [data-hnew]')) navigate({ kind: 'new' });
});

// ⌘1 to ⌘3 from anywhere, typing included: ⌘ and a digit types nothing.
// until keybindings.json (commands plan Task 5)
document.addEventListener('keydown', (e) => {
  const mode = ({ '1': 'home', '2': 'overview', '3': 'focus' } as const)[e.key as '1' | '2' | '3'];
  if (!mode || !e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) return;
  e.preventDefault();
  showHome(mode);
});

