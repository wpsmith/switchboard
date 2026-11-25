// Renders search results as HTML
import type { SearchResults, SearchGroup, SearchHit, SearchFilters, MachineSearch } from '../../shared/search.js';
import type { SearchForm, Row, SearchState } from './state.js';
import type { MachineId, Session, Snapshot } from '../../shared/types.js';
import { ROLE_WORDS } from '../../shared/search.js';
import { esc } from '../format.js';
import { hhmm } from '../format.js';
import { rows as buildRows, recent, getState, setFilters } from './state.js';
import { DEFAULT_FILTERS } from '../../shared/search.js';
import { restoreAgent } from '../views/trash.js';
import { where } from '../views/sidebar.js';

const SNIPPET_LENGTHS: Record<SearchForm, number> = {
  full: 160,
  compact: 110,
  flat: 90,
};

function renderMark(text: string, ranges: [number, number][]): string {
  if (ranges.length === 0) return esc(text);

  let html = '';
  let pos = 0;

  for (const [start, end] of ranges) {
    if (start > pos) {
      html += esc(text.slice(pos, start));
    }
    html += `<mark>${esc(text.slice(start, end))}</mark>`;
    pos = end;
  }

  if (pos < text.length) {
    html += esc(text.slice(pos));
  }

  return html;
}

function renderSnippet(hit: SearchHit, maxLen: number): string {
  const { text, ranges, before, after } = hit.snippet;
  const truncated = text.slice(0, maxLen);
  const truncRanges = ranges
    .map(([a, b]) => [a, Math.min(b, maxLen)] as [number, number])
    .filter(([a, b]) => a < maxLen && b > 0);

  let html = '';
  if (before) html += '… ';
  html += renderMark(truncated, truncRanges);
  if (after || text.length > maxLen) html += ' …';

  return html;
}

// Renders search results as count + mstrip + rows. Caller must provide role="listbox" container.
// `seeAll`: the overlay's "See all" row (full form); the Search view passes false.
export function renderResults(form: SearchForm, st: SearchState, snap: Snapshot, seeAll = form === 'full'): string {
  if (!st.results) {
    return renderEmpty(st, form);
  }
  // Nothing matched: the machines searched, then why; while a machine still searches, only its progress
  if (!st.results.groups.length && st.query.trim()) {
    const strip = form === 'flat' ? '' : renderMachineStrip(st.results.machines, snap);
    return Object.values(st.results.machines).some((m) => m.state === 'searching') ? strip : strip + renderNoMatches(st, snap);
  }

  const allRows = buildRows(st.results, st.expanded, form, seeAll);
  const snippetLen = SNIPPET_LENGTHS[form];

  let html = '';

  // Count line
  if (form !== 'flat') {
    html += renderCount(st.results);
  }

  // Machine strip
  if (form !== 'flat') {
    html += renderMachineStrip(st.results.machines, snap);
  }

  // Results rows (no wrapper div, caller provides the container)
  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i];
    const isSelected = row.key === st.sel;

    if (row.type === 'see-all') {
      const total = st.results.groups.reduce((sum, g) => sum + g.hits.length, 0);
      html += `<div class="rrow seeall" role="option" id="r-${i}" aria-selected="${isSelected}" data-key="see-all">`;
      html += `<span>See all ${total} results in Search view</span>`;
      html += `<kbd>⌘↵</kbd>`;
      html += `</div>`;
    } else if (row.type === 'head') {
      const group = st.results.groups[row.groupIdx];
      const session = snap.sessions.find(s => s.id === group.sessionId);
      html += renderGroupHead(group, session, snap);
    } else if (row.type === 'hit') {
      const group = st.results.groups[row.groupIdx];
      const hit = group.hits[row.hitIdx];
      html += renderHitRow(hit, group, snippetLen, isSelected, i);
    } else if (row.type === 'more') {
      const group = st.results.groups[row.groupIdx];
      html += `<button class="more" role="option" id="r-${i}" aria-selected="${isSelected}" data-key="${esc(row.key)}" data-expand="${esc(group.sessionId)}">${row.remaining} more in ${esc(getSessionName(group.sessionId, snap))}</button>`;
    }
  }

  return html;
}

function renderEmpty(st: SearchState, form: SearchForm): string {
  if (!st.query.trim()) {
    // Recent searches (the overlay and the Search view; the sidebar has its own "Recent:" line), then the tips
    const recentList = form === 'full' ? recent() : [];
    let html = `<div class="empty">`;

    if (recentList.length > 0) {
      html += `<h4>Recent searches</h4>`;
      html += `<div class="recent">`;
      for (const q of recentList) {
        html += `<button type="button" data-recent="${esc(q)}">${esc(q)}</button>`;
      }
      html += `</div>`;
    }

    html += `<ul>`;
    html += `<li>Typos are fine: migratoin finds migration.</li>`;
    html += `<li>Words can be in any order.</li>`;
    html += `</ul>`;
    html += `</div>`;
    return html;
  }

  return renderNoMatches(st, null);
}

function renderNoMatches(st: SearchState, snap: Snapshot | null): string {
  const results = st.results;
  const hasFilters = !isDefaultFilters(st.filters);

  let html = `<div class="none">`;
  html += `<b>No matches for “${esc(st.query)}”</b>`;

  if (hasFilters) {
    html += `<p>Filters are on.</p>`;
    html += `<button class="chip" data-clear-filters>Clear filters</button>`;
  } else if (results && snap) {
    const sessionCount = snap.sessions.filter((s) => s.trashedAt == null).length;
    html += `<p>Searched messages and transcripts in ${sessionCount} sessions.</p>`;
  }

  // Offline machines note
  if (results && snap) {
    for (const [machineId, status] of Object.entries(results.machines)) {
      if (status.state === 'offline') {
        html += `<p><b>${esc(getMachineLabel(machineId, snap))}</b> is offline, so its transcripts weren't searched.</p>`;
      }
    }
  }

  // Removed sessions hint
  if (results && results.removedHits > 0 && !st.filters.removed) {
    html += `<p>${results.removedHits} matches in removed sessions: <button class="chip" data-include-removed>include them</button></p>`;
  }

  html += `</div>`;
  return html;
}

function renderCount(results: SearchResults): string {
  const totalHits = results.groups.reduce((sum, g) => sum + g.hits.length, 0);
  const sessionCount = results.groups.length;

  let html = `<div class="count">`;
  html += `${totalHits} matches in ${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}`;

  if (results.removedHits > 0) {
    html += ` · <button class="linkbtn" data-toggle-removed>+${results.removedHits} in removed sessions</button>`;
  }

  if (results.capped) {
    html += ` · Showing the newest matches. Add a word or a filter to narrow it.`;
  }

  html += `</div>`;
  return html;
}

function renderMachineStrip(machines: Record<MachineId, MachineSearch>, snap: Snapshot): string {
  const entries = Object.entries(machines);
  if (entries.length === 0) return '';

  let html = `<div class="mstrip" role="status" aria-label="Machines searched">`;

  for (const [machineId, status] of entries) {
    const label = getMachineLabel(machineId, snap);

    if (status.state === 'done') {
      html += `<span class="mchip"><b>${esc(label)}</b> ${status.n}</span>`;
    } else if (status.state === 'searching') {
      const pct = status.total ? Math.round((status.done / status.total) * 100) : 0;
      html += `<span class="mchip busy">`;
      // "<label> … searching … p%": the spinner and the bar between the words
      html += `<b>${esc(label)}</b> <span class="spin" role="img" aria-label="Searching"></span> searching `;
      html += `<span class="bar2"><i style="width:${pct}%"></i></span> ${pct}%`;
      html += `</span>`;
    } else if (status.state === 'offline') {
      const storedTo = status.storedTo ? hhmm(status.storedTo) : 'unknown time';
      html += `<span class="mchip off" title="Offline: its transcripts were not searched. Its stored messages, up to ${storedTo}, were.">`;
      html += `<b>${esc(label)}</b> offline · stored messages only · ${status.n}`;
      html += `</span>`;
    } else if (status.state === 'failed') {
      html += `<span class="mchip off" title="${esc(status.error)}">`;
      html += `<b>${esc(label)}</b> transcripts failed · ${status.n}`;
      html += `</span>`;
    }
  }

  html += `</div>`;
  return html;
}

function renderGroupHead(group: SearchGroup, session: any, snap: Snapshot): string {
  const name = session?.name ?? 'Unknown';
  const folder = session?.folder ?? '';
  const isRemoved = group.removed;
  const machineLabel = getMachineLabel(group.machine, snap);
  const isRemote = group.machine !== 'local';

  let html = `<div class="rhead">`;

  // The sidebar's local/remote icon (spec 5.5)
  html += where(session ?? ({ machine: group.machine } as Session), machineLabel);

  html += `<span class="name">${esc(name)}</span>`;

  if (isRemoved) {
    html += `<span class="tag rm">Removed</span>`;
    html += `<button class="restore" data-restore="${esc(group.sessionId)}">Restore</button>`;
  }

  if (isRemote) {
    html += `<span class="mlabel">${esc(machineLabel)}</span>`;
  }

  if (folder) {
    html += `<span class="dir">${esc(folder)}</span>`;
  }

  html += `<span class="n">${group.hits.length}</span>`;
  html += `</div>`;

  return html;
}

function renderHitRow(hit: SearchHit, group: SearchGroup, snippetLen: number, isSelected: boolean, idx: number): string {
  const isTx = hit.source === 'transcript';
  const roleWord = ROLE_WORDS[hit.role];
  const time = hhmm(hit.ts);

  let html = `<div class="rrow ${isTx ? 'tx' : ''}" role="option" id="r-${idx}" aria-selected="${isSelected}" data-key="${esc(hit.key)}" data-hit="${esc(hit.key)}">`;

  html += `<div class="meta">`;
  html += `<span class="kind ${hit.source === 'message' ? 'msg' : 'tx'}">${hit.source === 'message' ? 'message' : 'transcript'}</span>`;
  html += `<span>${roleWord}</span>`;

  if (isTx && hit.line) {
    html += `<span>line ${hit.line}</span>`;
  }

  html += `<span class="t">${time}</span>`;
  html += `</div>`;

  html += `<div class="snip">${renderSnippet(hit, snippetLen)}</div>`;

  html += `</div>`;

  return html;
}

export function filterRow(
  filters: SearchFilters,
  machines: Array<{ id: string; label: string }>,
  options: { transcripts: boolean }
): string {
  let html = `<div class="filters">`;

  // Machine select
  html += `<select data-filter="machine" aria-label="Machine">`;
  html += `<option value="all"${filters.machine === 'all' ? ' selected' : ''}>All machines</option>`;
  for (const m of machines) {
    html += `<option value="${esc(m.id)}"${filters.machine === m.id ? ' selected' : ''}>${esc(m.label)}</option>`;
  }
  html += `</select>`;

  // Where segment
  html += `<div class="seg" role="radiogroup" aria-label="Local or remote">`;
  html += `<button data-where="all" aria-pressed="${filters.where === 'all'}"${filters.where === 'all' ? ' aria-checked="true"' : ''}>Both</button>`;
  html += `<button data-where="local" aria-pressed="${filters.where === 'local'}"${filters.where === 'local' ? ' aria-checked="true"' : ''}>Local</button>`;
  html += `<button data-where="remote" aria-pressed="${filters.where === 'remote'}"${filters.where === 'remote' ? ' aria-checked="true"' : ''}>Remote</button>`;
  html += `</div>`;

  // Since select
  html += `<select data-filter="since" aria-label="Time range">`;
  html += `<option value="any"${filters.since === 'any' ? ' selected' : ''}>Any time</option>`;
  html += `<option value="today"${filters.since === 'today' ? ' selected' : ''}>Today</option>`;
  html += `<option value="7d"${filters.since === '7d' ? ' selected' : ''}>Last 7 days</option>`;
  html += `<option value="30d"${filters.since === '30d' ? ' selected' : ''}>Last 30 days</option>`;
  html += `</select>`;

  // Messages checkbox
  html += `<label class="tog">`;
  html += `<input type="checkbox" data-filter="messages"${filters.messages ? ' checked' : ''}>`;
  html += `<span>Messages</span>`;
  html += `</label>`;

  // Transcripts and Tool output: only while transcript search is on (dark launch, R6)
  if (options.transcripts) {
    html += `<label class="tog" title="Tool calls, thinking and history from the transcript files">`;
    html += `<input type="checkbox" data-filter="transcripts"${filters.transcripts ? ' checked' : ''}>`;
    html += `<span>Transcripts</span>`;
    html += `</label>`;

    // Tool output (disabled unless transcripts is on)
    html += `<label class="tog${!filters.transcripts ? ' off' : ''}" title="Tool output lines (test failures, logs) from the transcripts. Off by default.">`;
    html += `<input type="checkbox" data-filter="toolOutput"${filters.toolOutput ? ' checked' : ''}${!filters.transcripts ? ' disabled' : ''}>`;
    html += `<span>Tool output</span>`;
    html += `</label>`;
  }

  // Include removed
  html += `<label class="tog" title="Sessions in the Trash">`;
  html += `<input type="checkbox" data-filter="removed"${filters.removed ? ' checked' : ''}>`;
  html += `<span>Include removed</span>`;
  html += `</label>`;

  // Clear filters button
  if (!isDefaultFilters(filters)) {
    html += `<button class="chip" data-clear-filters>Clear filters</button>`;
  }

  html += `</div>`;
  return html;
}

export function isDefaultFilters(filters: SearchFilters): boolean {
  return (
    filters.machine === 'all' &&
    filters.where === 'all' &&
    filters.since === 'any' &&
    filters.messages === true &&
    filters.transcripts === true &&
    filters.toolOutput === false &&
    filters.removed === false
  );
}

export function getMachineLabel(id: MachineId, snap: Snapshot): string {
  if (id === 'local') return 'This Mac';
  const machine = snap.machines.find(m => m.id === id);
  return machine?.label ?? id;
}

function getSessionName(id: string, snap: Snapshot): string {
  const session = snap.sessions.find(s => s.id === id);
  return session?.name ?? 'Unknown';
}

/**
 * Redraws `list` with `draw`, scrolling it so the row `key` keeps its place on screen (spec 5.5: as hits stream in,
 * the selection doesn't jump), and keeping focus on a button in it. Returns how far up the row still moved, when the
 * list couldn't scroll that far.
 */
export function keepPlace(list: HTMLElement, key: string | null, draw: () => void): number {
  const row = (): HTMLElement | null => (key ? list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null);
  const top = row()?.getBoundingClientRect().top, focused = focusOf(list);
  draw();
  if (focused) list.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  const now = row();
  if (top === undefined || !now) return 0;
  list.scrollTop += now.getBoundingClientRect().top - top;
  return top - now.getBoundingClientRect().top;
}

/** What finds the focused button in `list` again after a redraw: its own attribute, never its place among the others. */
function focusOf(list: HTMLElement): string | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLButtonElement) || !list.contains(el)) return null;
  const attr = ['data-key', 'data-restore', 'data-recent', 'data-toggle-removed', 'data-include-removed', 'data-clear-filters'].find((a) => el.hasAttribute(a));
  return attr ? `button[${attr}="${CSS.escape(el.getAttribute(attr)!)}"]` : null;
}

export function handleRestore(target: HTMLElement): void {
  const id = target.getAttribute('data-restore');
  if (id) restoreAgent(id);
}

/** A selector that finds the same filter control after the row is rebuilt. */
function controlOf(el: Element | null): string | null {
  if (!(el instanceof HTMLElement)) return null;
  if (el.dataset.filter) return `[data-filter="${el.dataset.filter}"]`;
  if (el.dataset.where) return `[data-where="${el.dataset.where}"]`;
  return null;
}

/** Puts the filter row `html` right after `anchor`, in place of the one there, keeping focus on the same control. */
export function replaceFilters(anchor: Element, html: string): void {
  const old = anchor.nextElementSibling?.classList.contains('filters') ? anchor.nextElementSibling : null;
  const focused = old?.contains(document.activeElement) ? controlOf(document.activeElement) : null;
  old?.remove();
  anchor.insertAdjacentHTML('afterend', html);
  if (focused) anchor.parentElement?.querySelector<HTMLElement>(`.filters ${focused}`)?.focus();
}

/** A click on the filter row or on the results' filter buttons (Clear filters, include removed): applies it. */
export function filterClick(target: HTMLElement): void {
  const whereBtn = target.closest<HTMLElement>('[data-where]');
  if (whereBtn) return setFilters({ where: whereBtn.dataset.where as SearchFilters['where'] });
  if (target instanceof HTMLInputElement && target.type === 'checkbox') {
    if (target.dataset.filter === 'messages') setFilters({ messages: target.checked });
    else if (target.dataset.filter === 'transcripts') setFilters({ transcripts: target.checked });
    else if (target.dataset.filter === 'toolOutput') setFilters({ toolOutput: target.checked });
    else if (target.dataset.filter === 'removed') setFilters({ removed: target.checked });
    return;
  }
  if (target.dataset.clearFilters !== undefined) return setFilters({ ...DEFAULT_FILTERS });
  // Restore buttons ([data-restore]) are trash.ts's window click listener's (agent.restore); the Snapshot that
  // follows runs the search again.
  if (target.dataset.includeRemoved !== undefined) return setFilters({ removed: true });
  if (target.dataset.toggleRemoved !== undefined) setFilters({ removed: !getState().filters.removed });
}

/** The filter row's selects report their new value on change, not click. */
export function filterChange(target: HTMLElement): void {
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.dataset.filter === 'machine') setFilters({ machine: target.value });
  else if (target.dataset.filter === 'since') setFilters({ since: target.value as SearchFilters['since'] });
}
