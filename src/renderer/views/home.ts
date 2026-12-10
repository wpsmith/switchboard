// The home pane (home feed spec 5.1, 5.2): the main pane whenever no agent is open, in one of three views.
// The view is this pane's state, not a router kind, so the switcher, the title and ⌘1 to ⌘3 redraw in place.
import type { Snapshot } from '../../shared/types';
import { currentView, mainView, navigate, refresh, registerView, snapshot } from '../router';
import { home, homePrefs, resetVisit, type Mode, cafeOn } from '../home/state';
import { feedGroups, feedHtml, grow, homeHead, sortToggle } from '../home/cards';
import { dayStarts } from '../home/order';
import { renderOverview } from '../home/overview';
import { removed } from './trash';
import { renderFocus } from '../home/focus';
import { redraw } from '../home/tip';

const NAME: Record<Mode, string> = { home: 'Home', overview: 'Overview', focus: 'Focus', cafe: 'The Café' };
const COMMAND_MODE: Record<string, Mode> = { 'view.home': 'home', 'view.overview': 'overview', 'view.focus': 'focus', 'view.cafe': 'cafe' };

const head = (mode: Mode): string => `<div class="head hhead"><span class="name">${NAME[mode]}</span></div>`;

let painted = '';
/** Writes `html` into the pane unless it's what is already there (Review Focus 1); paintInto does the writing. */
export function paint(root: HTMLElement, html: string): void {
  if (html === painted && root.firstElementChild) return;
  painted = html;
  drawn.delete(root); // paint's own string decides (R20: leaving the Café clears it)
  paintInto(root, html);
}

const drawn = new WeakMap<HTMLElement, string>();
/**
 * Writes `html` into `el` unless it's what was last written there (each element keeps its own, R20). A rewrite keeps
 * every reply box's text, selection and focus, and the feed's scroll. The Café's dialogue writes its card with it.
 */
export function paintInto(el: HTMLElement, html: string): void {
  if (drawn.get(el) === html && el.firstElementChild) return;
  drawn.set(el, html);
  const drafts = [...el.querySelectorAll<HTMLTextAreaElement>('textarea[data-for]')].map((t) => ({
    id: t.dataset.for!, value: t.value, start: t.selectionStart, end: t.selectionEnd, focused: t === document.activeElement
  }));
  const top = el.querySelector('.feed')?.scrollTop ?? 0;
  redraw(el, html); // focus on a header button or a tile comes back on the redrawn one, found by its tooltip's id
  for (const d of drafts) {
    const t = el.querySelector<HTMLTextAreaElement>(`textarea[data-for="${CSS.escape(d.id)}"]`);
    if (!t) continue;
    t.value = d.value;
    t.setSelectionRange(d.start, d.end);
    grow(t);
    if (d.focused) t.focus();
  }
  const feed = el.querySelector('.feed');
  if (feed) feed.scrollTop = top;
}

let fetchedJson = '';
/** Fetches today's and yesterday's feed, then redraws. A fetch for an older bound is dropped. */
export function fetchFeed(): void {
  const since = dayStarts(Date.now()).yesterday;
  home.fetchedSince = since;
  window.inbox.getFeed(since).then((entries) => {
    if (since !== home.fetchedSince) return;
    const json = JSON.stringify(entries);
    if (json === fetchedJson) return; // the same feed: nothing to redraw
    fetchedJson = json;
    home.entries = entries;
    refresh();
  }, console.error);
}

const feedView = (mode: Mode) => (root: HTMLElement): void =>
  paint(root, `<div class="hpane">${homeHead(NAME[mode], sortToggle())}<div class="feed">${feedHtml(feedGroups())}</div></div>`);

let cafeToken = 0;
let cafeModule: { mountCafe(root: HTMLElement): void; unmountCafe(): void } | null = null;
let wasCafe = false;

function renderCafe(root: HTMLElement): void {
  const token = ++cafeToken;
  wasCafe = true;
  paint(root, '<div class="hpane cafe"><p class="cafe-wait">Opening the café…</p></div>');
  if (cafeModule) return cafeModule.mountCafe(root); // loaded: at once, so a card button's refresh() finds its redrawn box
  import('../cafe/cafe').then((m) => {
    if (token !== cafeToken) return; // different visit
    if (currentView()?.kind !== 'home' || home.mode !== 'cafe') return; // no longer showing
    cafeModule = m;
    m.mountCafe(root);
  }, console.error);
}

/** Leaves the Café: bumps the token, unmounts, and clears painted (R20). */
function leaveCafe(): void {
  if (!wasCafe) return; // never was in cafe, so nothing to clean up
  wasCafe = false;
  cafeToken++;
  if (cafeModule) {
    cafeModule.unmountCafe();
    cafeModule = null;
  }
  painted = ''; // R20: repaint Home after the Café
}

/** Each view's renderer: Home is the feed, Overview adds the tiles, Focus shows one waiting item at a time. */
export const renderers: Record<Mode, (root: HTMLElement) => void> = {
  home: feedView('home'),
  overview: renderOverview,
  focus: renderFocus,
  cafe: renderCafe
};

// Launch opens view.default, or with 'last' the remembered view (spec 5.2); read once, from the first Snapshot.
// Coming back to the pane later (an agent removed, the title) keeps the view it was in.
let launched = false;
function launch(): void {
  const snap = snapshot() as Snapshot | null;
  if (launched || !snap) return;
  launched = true;
  const d = snap.settings.view?.default ?? 'last', remembered = homePrefs(snap.settings).view; // old fixtures have no `view`
  home.lastFeedMode = d === 'home' || d === 'overview' ? d : remembered;
  home.mode = d === 'last' ? remembered : d;
}

/** Shows the home pane in `mode`. Home and Overview are remembered; Focus and cafe aren't. */
export function showHome(mode: Mode): void {
  launch();
  launched = true; // chosen before the first Snapshot: the choice beats the remembered view
  home.mode = mode;
  if (mode === 'home' || mode === 'overview') {
    home.lastFeedMode = mode;
    void window.inbox.updateSettings({ home: { view: mode } }).catch(console.error);
  }
  if (currentView()?.kind === 'home') refresh();
  else navigate({ kind: 'home' });
}

/** The pressed view, while the home pane shows; none while an agent (or anything else) is open. */
export function paintSwitcher(): void {
  const on = currentView()?.kind === 'home';
  if (mainView()?.kind !== 'home' || home.mode !== 'cafe') leaveCafe(); // the Café isn't showing (Settings over it still is)
  const snap = snapshot();
  for (const b of document.querySelectorAll<HTMLButtonElement>('.views [data-mode]')) {
    b.setAttribute('aria-pressed', String(on && b.dataset.mode === home.mode));
    if (b.dataset.mode === 'cafe') b.hidden = !cafeOn(snap.settings);
  }
}

/** Runs a home command; runRendererCommand (commands.ts) calls it. False when `id` isn't one. */
export function runHomeCommand(id: string): boolean {
  const mode = COMMAND_MODE[id];
  if (mode) {
    if (mode === 'cafe' && !cafeOn(snapshot().settings)) return true; // guard: flag off does nothing
    showHome(mode);
  } else if (id === 'home.markAllSeen') void window.inbox.updateSettings({ homeSeenAt: Date.now() }).catch(console.error);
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

  // Guard: flag turned off while cafe shows
  if (home.mode === 'cafe' && !cafeOn(snap.settings)) {
    home.mode = home.lastFeedMode;
    leaveCafe();
  }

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
    leaveCafe();
    paint(root, `<div class="hpane">${head(home.mode)}<div class="hnone"><p>No agents yet</p><button type="button" class="chip pri" data-hnew>New session</button></div></div>`);
  } else {
    if (home.mode !== 'cafe') leaveCafe();
    renderers[home.mode](root);
  }
  paintSwitcher();
});

document.querySelector('.bar')?.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.views [data-mode], .bar .title');
  if (b) showHome(b.dataset.mode ? (b.dataset.mode as Mode) : home.lastFeedMode);
});
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest('.hpane [data-hnew]')) navigate({ kind: 'new' });
});

