// The home pane (home feed spec 5.1, 5.2): the main pane whenever no agent is open, in one of three views.
// The view is this pane's state, not a router kind, so the switcher, the title and ⌘1 to ⌘3 redraw in place.
import type { Snapshot } from '../../shared/types';
import { currentView, navigate, refresh, registerView, snapshot } from '../router';
import { home, homePrefs, resetVisit, type Mode } from '../home/state';
import { removed } from './trash';

const NAME: Record<Mode, string> = { home: 'Home', overview: 'Overview', focus: 'Focus' };
const COMMAND_MODE: Record<string, Mode> = { 'view.home': 'home', 'view.overview': 'overview', 'view.focus': 'focus' };

const head = (mode: Mode): string => `<div class="head hhead"><span class="name">${NAME[mode]}</span></div>`;

/** Each view's renderer; the feed, Overview and Focus tasks replace these. */
export const renderers: Record<Mode, (root: HTMLElement) => void> = {
  home: (root) => void (root.innerHTML = `<div class="hpane">${head('home')}</div>`),
  overview: (root) => void (root.innerHTML = `<div class="hpane">${head('overview')}</div>`),
  focus: (root) => void (root.innerHTML = `<div class="hpane">${head('focus')}</div>`)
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

/** Runs a home command (commands plan Task 4 calls this first); false when `id` isn't one. */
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

registerView('home', (root) => {
  launch();
  if (!root.querySelector('.hpane')) resetVisit(); // the router emptied the pane: a new visit
  const snap = snapshot();
  if (noAgents(snap)) {
    root.innerHTML = `<div class="hpane">${head(home.mode)}<div class="hnone"><p>No agents yet</p><button type="button" class="chip pri" data-hnew>New session</button></div></div>`;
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

window.inbox.onRunCommand((c) => void runHomeCommand(c.id));
