// The command palette (⌘⇧P) and quick open for agents (⌘P), spec 5.2, plus the one keydown listener that
// turns keys into commands (spec 5.4). One overlay over the main pane; text starting with ">" lists commands,
// anything else lists agents, as in VS Code. It sits beside #main, not in it, so a view's redraw keeps it.
import type { CommandInfo } from '../../shared/commands';
import type { Keybinding, Snapshot } from '../../shared/types';
import { evalWhen } from '../../shared/when';
import { esc, hhmm } from '../format';
import { refresh, snapshot } from '../router';
import { context, execute } from '../commands';
import { fuzzyScore } from '../fuzzy';
import { effective, formatKey, keyOf, resolveKey } from '../keys';
import { agentOrder } from './trash';
import { parseTokens } from '../../shared/search-match';
import { getState, setQuery, setFilters, onChange } from '../search/state';
import { openHit } from '../search/find';
import { openSearchView } from '../search/view';
import { ROLE_WORDS } from '../../shared/search';

// --- keybindings ---

const CHORD_MS = 1500;
let bindings: Keybinding[] = [];

/** Fetches the bindings; a change redraws, so shortcuts shown (Open Keyboard Shortcuts) stay current. */
export function loadBindings(): void {
  void window.inbox.getKeybindings().then((b) => {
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
  if (r) void execute(r.command, argsOf(r.args));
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
  cmds: CommandInfo[];
  ids?: string[];
  back: Element | null;
  searchUnsubscribe?: () => void;
} | null = null;

function close(restore = true): void {
  if (!pal) return;
  const { wrap, back, searchUnsubscribe } = pal;
  if (searchUnsubscribe) searchUnsubscribe();
  pal = null;
  wrap.remove();
  if (restore && back instanceof HTMLElement && back.isConnected) back.focus();
}

function commandItems(q: string): Item[] {
  const rec = recent();
  const rank = (id: string) => (rec.includes(id) ? rec.indexOf(id) : RECENT_MAX);
  return pal!.cmds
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

function searchItems(): Item[] {
  const st = getState();
  if (!st.results) return [];

  const snap = snapshot();
  const items: Item[] = [];

  // One row per session, showing best hit
  for (const group of st.results.groups) {
    if (group.hits.length === 0) continue;

    const session = snap.sessions.find(s => s.id === group.sessionId);
    if (!session) continue;

    const hit = group.hits[0];
    const remaining = group.hits.length - 1;
    const machineLabel = snap.machines.find(m => m.id === session.machine)?.label ?? session.machine;

    // Render snippet (90 chars for flat mode)
    const { text, ranges, before, after } = hit.snippet;
    const truncated = text.slice(0, 90);
    const truncRanges = ranges
      .map(([a, b]) => [a, Math.min(b, 90)] as [number, number])
      .filter(([a, b]) => a < 90 && b > 0);

    let snip = '';
    if (before) snip += '… ';
    let pos = 0;
    for (const [start, end] of truncRanges) {
      if (start > pos) snip += esc(truncated.slice(pos, start));
      snip += `<mark>${esc(truncated.slice(start, end))}</mark>`;
      pos = end;
    }
    if (pos < truncated.length) snip += esc(truncated.slice(pos));
    if (after || text.length > 90) snip += ' …';

    const roleWord = ROLE_WORDS[hit.role];
    const kind = hit.source === 'message' ? 'message' : 'transcript';
    const plusN = remaining > 0 ? ` (+${remaining})` : '';

    // Palette row format: flat structure like agent rows
    items.push({
      html: `<span class="ttl">${esc(session.name)}${plusN}</span><span class="snip">${kind} · ${roleWord} · ${snip}</span>${session.machine === 'local' ? '' : `<span class="mlabel">${esc(machineLabel)}</span>`}`,
      run: () => {
        close();
        const words = st.query.split(/\s+/).filter(Boolean);
        openHit(hit, group, words, 'quick');
      }
    });
  }

  return items;
}

function paint(): void {
  if (!pal) return;
  const text = pal.input.value, commands = text.startsWith('>'), search = text.startsWith('%');
  const q = commands || search ? text.slice(1).trim() : text.trim();

  if (search) {
    pal.input.setAttribute('aria-label', 'Search messages');
    pal.list.setAttribute('aria-label', 'Search results');

    // Parse tokens and update search state
    const snap = snapshot();
    const { query, filters } = parseTokens(q, snap.machines);
    setQuery(query);
    if (Object.keys(filters).length > 0) {
      setFilters(filters);
    }

    // Items come from search state
    pal.items = searchItems();
  } else {
    pal.input.setAttribute('aria-label', commands ? 'Type a command' : 'Type an agent name');
    pal.list.setAttribute('aria-label', commands ? 'Commands' : 'Agents');
    pal.items = commands ? commandItems(q) : agentItems(q, snapshot());
  }
  pal.sel = 0;

  // Check if search is available
  const hasSearch = pal.cmds.some(c => c.id === 'search.open');
  const noMatchMsg = commands
    ? 'No matching commands'
    : pal.ids
    ? 'No matching agents in that folder'
    : hasSearch
    ? 'No matching agents. Type % to search messages, > for commands.'
    : 'No matching agents. Type > for commands.';

  pal.list.innerHTML = pal.items.length
    ? pal.items.map((it, i) => `<div class="row" role="option" id="pal-${i}" data-i="${i}" aria-selected="${i === 0}">${it.html}</div>`).join('')
    : `<div class="none">${noMatchMsg}</div>`;
  select(0);
}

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
  const cmds = (await window.inbox.listCommands()).filter((c) => !c.args?.some((a) => a.required) && evalWhen(c.when, ctx));
  close(false); // a second open while this one waited

  // Check if search is available
  const hasSearch = cmds.some(c => c.id === 'search.open');
  const placeholder = hasSearch
    ? 'Search agents by name, or start with % to search messages'
    : 'Search agents by name';

  const wrap = document.createElement('div');
  wrap.className = 'pal-wrap';
  wrap.innerHTML = `<div class="pal" role="dialog" aria-label="Command palette">
    <input type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}">
    <div class="pal-list" id="pal-list" role="listbox"></div></div>`;
  const input = wrap.querySelector('input')!, list = wrap.querySelector<HTMLElement>('.pal-list')!;

  // Subscribe to search state changes
  const searchUnsubscribe = onChange(() => {
    if (pal && input.value.startsWith('%')) {
      paint();
    }
  });

  pal = { wrap, input, list, items: [], sel: 0, cmds, ids, back, searchUnsubscribe };
  input.value = text;
  input.addEventListener('input', paint);
  input.addEventListener('keydown', (e) => {
    const k = keyOf(e);
    const isSearch = pal?.input.value.startsWith('%');

    if (k === 'escape') close();
    else if (k === 'down' || k === 'up') select((pal?.sel ?? 0) + (k === 'down' ? 1 : -1));
    else if (k === 'cmd+enter' && isSearch) {
      // ⌘↵ in search mode opens Search view with filters
      const text = pal?.input.value.slice(1).trim() ?? '';
      const snap = snapshot();
      const { query, filters } = parseTokens(text, snap.machines);
      close();
      // Build query string with tokens
      let queryStr = query;
      if (filters.machine && filters.machine !== 'all') {
        queryStr += ` m:${filters.machine}`;
      }
      if (filters.where && filters.where !== 'all') {
        queryStr += ` in:${filters.where}`;
      }
      if (filters.since && filters.since !== 'any') {
        queryStr += ` since:${filters.since}`;
      }
      void execute('search.openView', { query: queryStr });
      return e.preventDefault();
    }
    else if (k === 'enter') runSelected();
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
  paint();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
