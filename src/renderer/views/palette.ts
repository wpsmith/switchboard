// The command palette (⌘⇧P) and quick open for agents (⌘P), spec 5.2, plus the one keydown listener that
// turns keys into commands (spec 5.4). One overlay over the main pane; text starting with ">" lists commands,
// anything else lists agents, as in VS Code. It sits beside #main, not in it, so a view's redraw keeps it.
import type { CommandInfo } from '../../shared/commands';
import type { Keybinding, Snapshot } from '../../shared/types';
import { evalWhen } from '../../shared/when';
import { esc, hhmm } from '../format';
import { refresh, snapshot } from '../router';
import { context, execute, runRendererCommand } from '../commands';
import { fuzzyScore } from '../fuzzy';
import { effective, formatKey, keyOf, resolveKey } from '../keys';
import { agentOrder } from './trash';
import { parseTokens, queryWords } from '../../shared/search-match';
import { getState, setSearch, onChange, stop } from '../search/state';
import { searchShown } from '../search/sidebar-field';
import { openHit } from '../search/find';
import { openSearchView } from '../search/view';
import { ROLE_WORDS, type SearchFilters, type SearchHit } from '../../shared/search';

// --- keybindings ---

const CHORD_MS = 1500;
let bindings: Keybinding[] = [];

/** Fetches the bindings; a change redraws, so shortcuts shown (Open Keyboard Shortcuts) stay current. */
export function loadBindings(): void {
  void window.inbox.getKeybindings().then((b) => {
    document.documentElement.dataset.keysReady = ''; // shortcuts work from here on (e2e launches wait for it)
    if (JSON.stringify(b) === JSON.stringify(bindings)) return;
    bindings = b;
    refresh();
  }).catch(console.error);
}
// ponytail: one getKeybindings per Snapshot, as savedAnswers does; push them in the Snapshot if that gets slow.
loadBindings();
window.inbox.onSnapshot(loadBindings);

/** The key last bound to `id`, as macOS shows it (⇧⌘P), or ''. */
export function shortcutOf(id: string): string {
  const b = effective(bindings).filter((x) => x.command === id).at(-1);
  return b ? formatKey(b.key) : '';
}

const argsOf = (x: unknown): Record<string, unknown> =>
  x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};

let chord: string[] = [];
let chordTimer: ReturnType<typeof setTimeout> | undefined;
// Bubbling, and skipping handled keys: a field, a dialog or Monaco that acted on a key keeps it.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing) return;
  const k = keyOf(e);
  if (!k) return;
  clearTimeout(chordTimer);
  const r = resolveKey([...chord, k], bindings, context());
  if (r === 'pending') {
    e.preventDefault();
    chord.push(k);
    chordTimer = setTimeout(() => (chord = []), CHORD_MS);
    return;
  }
  const inChord = chord.length > 0;
  chord = [];
  if (!r && !inChord) return;
  e.preventDefault(); // a chord's second key never types
  if (!r) return;
  // ⌘P and ⌘⇧P open the field here, not through main (all main does with a ui caller's renderer command is send it
  // back): keys typed straight after them land in it, where a busy main's round trip lost them.
  if (r.command === 'app.quickOpen' || r.command === 'app.showCommands') runRendererCommand(r.command, argsOf(r.args));
  else void execute(r.command, argsOf(r.args));
});

// --- the overlay ---

const RECENT_KEY = 'switchboard.recentCommands';
const RECENT_MAX = 5;

const recent = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const remember = (id: string): void =>
  localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, RECENT_MAX)));

/** "Agent: Remove This Agent"; a title without its category gets it in front. */
export const labelOf = (c: CommandInfo): string => (c.title.startsWith(`${c.category}:`) ? c.title : `${c.category}: ${c.title}`);

interface Item {
  html: string;
  run(): void;
}

let pal: {
  wrap: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  items: Item[];
  sel: number;
  cmds?: CommandInfo[]; // undefined until listCommands answers
  enter?: boolean; // Enter pressed in ">" mode before they did: it runs the top row once they do
  failed?: boolean; // listCommands rejected: ">" mode says so
  ids?: string[];
  back: Element | null;
  searchUnsubscribe?: () => void;
  base?: SearchFilters; // the shared filters as "%" mode began; tokens override only the fields they name
} | null = null;

function close(restore = true): void {
  if (!pal) return;
  const { wrap, back, searchUnsubscribe } = pal;
  if (searchUnsubscribe) searchUnsubscribe();
  // `%` mode's search ends with it (spec 5.11), unless the sidebar or the Search view shows it
  if (searchMode(pal.input.value) && !searchShown()) stop();
  pal = null;
  wrap.remove();
  if (restore && back instanceof HTMLElement && back.isConnected) back.focus();
}

function commandItems(q: string): Item[] {
  const rec = recent();
  const rank = (id: string) => (rec.includes(id) ? rec.indexOf(id) : RECENT_MAX);
  return (pal!.cmds ?? [])
    .map((c) => ({ c, label: labelOf(c), score: fuzzyScore(q, labelOf(c)) }))
    .filter((x) => x.score !== null)
    // Opened, the 5 most recent come first (spec 5.2); once typing, the best match does, recent ones breaking ties.
    .sort((a, b) => (q ? 0 : rank(a.c.id) - rank(b.c.id)) || b.score! - a.score! || rank(a.c.id) - rank(b.c.id) || a.label.localeCompare(b.label))
    .map(({ c, label }) => {
      const cut = label.indexOf(': ') + 2, key = shortcutOf(c.id);
      return {
        html: `<span class="ttl"><span class="cat">${esc(label.slice(0, cut))}</span>${esc(label.slice(cut))}</span>${rank(c.id) < RECENT_MAX ? '<span class="tag">recently used</span>' : ''}${key ? `<kbd>${esc(key)}</kbd>` : ''}`,
        run: () => {
          remember(c.id);
          void execute(c.id);
        }
      };
    });
}

function agentItems(q: string, snap: Snapshot): Item[] {
  const label = (m: string) => snap.machines.find((x) => x.id === m)?.label ?? m;
  const only = pal!.ids && new Set(pal!.ids);
  // Names match fuzzily; folders and machine labels by plain text, since a whole path holds most letters.
  const has = (t: string) => (q && t.toLowerCase().includes(q.toLowerCase()) ? 1 : null);
  return agentOrder(snap)
    .filter((s) => !only || only.has(s.id))
    .map((s, i) => {
      const scores = [fuzzyScore(q, s.name), has(s.cwd), has(label(s.machine))].filter((x): x is number => x !== null);
      return { s, i, score: scores.length ? Math.max(...scores) : null };
    })
    .filter((x) => x.score !== null)
    .sort((a, b) => (q ? b.score! - a.score! : 0) || a.i - b.i) // no query: sidebar order
    .map(({ s }) => ({
      html: `<span class="ttl">${esc(s.name)}</span><span class="dir mono">${esc(s.cwd)}</span>${s.machine === 'local' ? '' : `<span class="mlabel">${esc(label(s.machine))}</span>`}`,
      run: () => void execute('agent.open', { id: s.id })
    }));
}

/** `%` in quick open (search spec 5.1): one row per session, its best hit on one line, "+N" for the rest, the hit's time. */
function searchItems(): Item[] {
  const st = getState();
  if (!st.results) return [];
  const snap = snapshot();
  const words = queryWords(st.query);
  return st.results.groups.flatMap((group) => {
    const session = snap.sessions.find((s) => s.id === group.sessionId), hit = group.hits[0];
    if (!session || !hit) return [];
    const label = snap.machines.find((m) => m.id === session.machine)?.label ?? session.machine;
    const more = group.hits.length - 1;
    return [{
      html: `<span class="ttl">${esc(session.name)}</span><span class="snip">${esc(hit.source)} · ${esc(ROLE_WORDS[hit.role])} · ${snipHtml(hit.snippet, SNIP_QUICK)}</span>${more > 0 ? `<span class="more">+${more}</span>` : ''}<span class="tag">${esc(hhmm(hit.ts))}</span>${session.machine === 'local' ? '' : `<span class="mlabel">${esc(label)}</span>`}`,
      run: () => openHit(hit, group, words, 'quick')
    }];
  });
}

const SNIP_QUICK = 90; // characters of snippet `%` shows (plan Global Constraints)

/** The snippet cut to `max` characters, its matches as <mark>, "…" where text was cut. */
function snipHtml(sn: SearchHit['snippet'], max: number): string {
  const text = sn.text.slice(0, max);
  let out = sn.before ? '… ' : '', pos = 0;
  for (const [a, b] of sn.ranges) {
    if (a >= text.length || a < pos) continue;
    const end = Math.min(b, text.length);
    out += `${esc(text.slice(pos, a))}<mark>${esc(text.slice(a, end))}</mark>`;
    pos = end;
  }
  return out + esc(text.slice(pos)) + (sn.after || sn.text.length > max ? ' …' : '');
}

/** True when text starting with "%" searches messages. */
const searchMode = (text: string): boolean => text.startsWith('%');

/**
 * Hands what follows "%" to the shared search state: the words and, from its tokens, the filters. The filters
 * carry over from the other surfaces: tokens go over the ones "%" mode began with, so deleting a token undoes it.
 */
function typeSearch(): void {
  if (!pal) return;
  if (!searchMode(pal.input.value)) return void (pal.base = undefined);
  pal.base ??= { ...getState().filters };
  const { query, filters } = parseTokens(pal.input.value.slice(1).trim(), snapshot().machines);
  const next = { ...pal.base, ...filters }, st = getState();
  if (query === st.query && JSON.stringify(next) === JSON.stringify(st.filters)) return;
  setSearch(query, next);
}

/**
 * Draws the list from the field and, for "%", the search state. It only reads: the field's input hands
 * text to the search state (typeSearch), whose changes come back here, so state written here would loop.
 */
function paint(): void {
  if (!pal) return;
  const text = pal.input.value, commands = text.startsWith('>'), search = searchMode(text);
  const q = commands || search ? text.slice(1).trim() : text.trim();
  pal.input.setAttribute('aria-label', search ? 'Search messages' : commands ? 'Type a command' : 'Type an agent name');
  pal.list.setAttribute('aria-label', search ? 'Search results' : commands ? 'Commands' : 'Agents');
  pal.list.classList.toggle('srch', search); // the search styles' root (styles.css, % in ⌘P)
  pal.items = search ? searchItems() : commands ? commandItems(q) : agentItems(q, snapshot());
  const st = getState();
  const none = search
    ? !q ? `<div class="none">${TIPS.map(esc).join('<br>')}</div>`
      : st.results ? `<div class="none">${esc(`No matches for “${st.query}”`)}</div>`
      : '' // the first results are on their way
    : commands && pal.failed ? `<div class="none">Couldn’t load the commands.</div>`
    : commands && !pal.cmds ? '' // the commands are on their way
    : `<div class="none">${commands ? 'No matching commands'
      : pal.ids ? 'No matching agents in that folder'
      : 'No matching agents. Type % to search messages, &gt; for commands.'}</div>`;
  pal.list.innerHTML = pal.items.length
    ? pal.items.map((it, i) => `<div class="row" role="option" id="pal-${i}" data-i="${i}" aria-selected="${i === 0}">${it.html}</div>`).join('')
    : none;
  select(0); // the top row, as quick open always selects
}

const TIPS = ['Typos are fine: migratoin finds migration.', 'Words can be in any order.'];

function select(i: number): void {
  if (!pal) return;
  const rows = pal.list.querySelectorAll<HTMLElement>('[role=option]');
  if (!rows.length) return void pal.input.removeAttribute('aria-activedescendant');
  pal.sel = (i + rows.length) % rows.length;
  rows.forEach((r, n) => r.setAttribute('aria-selected', String(n === pal!.sel)));
  rows[pal.sel]!.scrollIntoView({ block: 'nearest' });
  pal.input.setAttribute('aria-activedescendant', `pal-${pal.sel}`);
}

function runSelected(i = pal?.sel ?? 0): void {
  const it = pal?.items[i];
  if (!it) return;
  close();
  it.run();
}

/**
 * Opens the overlay with `text` in it: '>' for the palette, '' for quick open. `ids` limits quick open to
 * those agents (agents.openFolder, spec 5.6). The palette lists commands whose `when` holds as it opens,
 * leaving out the ones that need an argument it can't ask for (quick open covers agent.open).
 */
export async function openPalette(text: string, ids?: string[]): Promise<void> {
  const back = pal?.back ?? document.activeElement;
  close(false);
  const ctx = context(); // before the overlay's field takes focus
  const fetched = window.inbox.listCommands();

  const wrap = document.createElement('div');
  wrap.className = 'pal-wrap';
  wrap.innerHTML = `<div class="pal" role="dialog" aria-label="Command palette">
    <input type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Search agents by name, or start with % to search messages">
    <div class="pal-list" id="pal-list" role="listbox"></div></div>`;
  const input = wrap.querySelector('input')!, list = wrap.querySelector<HTMLElement>('.pal-list')!;

  // Results arrive after the debounce and the search: redraw then, keeping the row the user moved to.
  const searchUnsubscribe = onChange(() => {
    if (!pal || !searchMode(input.value)) return;
    const sel = pal.sel;
    paint();
    select(Math.min(sel, Math.max(pal.items.length - 1, 0)));
  });

  pal = { wrap, input, list, items: [], sel: 0, ids, back, searchUnsubscribe };
  input.value = text;
  input.addEventListener('input', () => {
    typeSearch();
    paint();
  });
  input.addEventListener('keydown', (e) => {
    const k = keyOf(e);
    const isSearch = searchMode(pal?.input.value ?? '');

    if (k === 'escape') close();
    else if (k === 'down' || k === 'up') select((pal?.sel ?? 0) + (k === 'down' ? 1 : -1));
    else if (k === 'cmd+enter' && isSearch) {
      // The Search view, with the words as its query; the tokens are already the shared filters (typeSearch).
      typeSearch();
      close();
      void execute('search.openView', { query: getState().query });
    }
    else if (k === 'enter') {
      if (pal && !pal.cmds && pal.input.value.startsWith('>')) pal.enter = true;
      else runSelected();
    }
    else if (k === 'tab' || k === 'shift+tab') {} // focus stays in the field
    else return;
    e.preventDefault();
  });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps focus
  list.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('[data-i]');
    if (row) runSelected(Number(row.dataset.i));
  });
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) close();
  });
  (document.querySelector('dialog.smodal[open]') ?? document.querySelector('.body')!).append(wrap); // over the Settings modal when it's open
  typeSearch();
  paint();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  // The commands come after the field is up: keys typed meanwhile land in it, and what it holds then draws the list.
  const mine = pal;
  let cmds: CommandInfo[] | undefined;
  try {
    cmds = (await fetched).filter((c) => !c.args?.some((a) => a.required) && evalWhen(c.when, ctx));
  } catch (e) {
    console.error(e); // agent mode never needed them; ">" mode says they didn't load
  }
  if (pal !== mine) return; // closed, or a second open replaced it
  const enter = mine.enter;
  Object.assign(mine, { cmds: cmds ?? [], failed: !cmds, enter: false });
  if (!mine.input.value.startsWith('>')) return;
  paint();
  if (enter && cmds) runSelected();
}
