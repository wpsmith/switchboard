import type { MachineId } from './types.js';

export interface SearchFilters {
  machine: MachineId | 'all';
  where: 'all' | 'local' | 'remote';
  since: 'any' | 'today' | '7d' | '30d';
  messages: boolean;
  transcripts: boolean;
  toolOutput: boolean;
  removed: boolean;
}

export type HitRole = 'you' | 'claude' | 'subagent' | 'thinking' | 'tool-call' | 'tool-output' | 'other';

export interface SearchHit {
  key: string; // message: the item id; transcript: `${machine}:${file}:${line}:${part}`
  sessionId: string;
  machine: MachineId;
  source: 'message' | 'transcript';
  role: HitRole;
  ts: number;
  score: number;
  snippet: { text: string; ranges: [number, number][]; before: boolean; after: boolean };
  itemId?: string; // message hits
  file?: string; // transcript hits
  line?: number; // transcript hits
}

export interface SearchGroup {
  sessionId: string;
  machine: MachineId;
  removed: boolean;
  best: number;
  latest: number;
  hits: SearchHit[];
}

export type MachineSearch =
  | { state: 'searching'; n: number; done: number; total: number | null }
  | { state: 'done'; n: number }
  | { state: 'offline'; n: number; storedTo: number | null }
  | { state: 'failed'; n: number; error: string };

export interface SearchResults {
  id: number;
  groups: SearchGroup[];
  removedHits: number;
  capped: boolean;
  machines: Record<MachineId, MachineSearch>;
}

export type SearchEvent = {
  id: number;
  machine: MachineId;
  hits: SearchHit[];
  removedHits: number;
  capped?: boolean;
  status: MachineSearch;
};

export const DEFAULT_FILTERS: SearchFilters = {
  machine: 'all',
  where: 'all',
  since: 'any',
  messages: true,
  transcripts: true,
  toolOutput: false,
  removed: false,
};

export const ROLE_WORDS: Record<HitRole, string> = {
  you: 'You',
  claude: 'Claude',
  subagent: 'subagent',
  thinking: 'thinking',
  'tool-call': 'tool call',
  'tool-output': 'tool output',
  other: 'transcript',
};

/**
 * Converts a since filter to milliseconds timestamp.
 * - 'any': -Infinity
 * - 'today': local midnight
 * - '7d': 7 days ago
 * - '30d': 30 days ago
 */
export function sinceMs(since: SearchFilters['since'], now: number): number {
  if (since === 'any') return -Infinity;

  if (since === 'today') {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  const days = since === '7d' ? 7 : 30;
  return now - days * 24 * 60 * 60 * 1000;
}

/**
 * Groups hits by session, sorts by rank, splits removed sessions.
 * Groups sort by best score desc, then latest ts desc.
 * Hits within group sort by score desc, then ts desc.
 */
export function groupHits(
  hits: SearchHit[],
  removed: (sessionId: string) => boolean
): { groups: SearchGroup[]; removedHits: number } {
  const groupMap = new Map<string, SearchGroup>();
  let removedHits = 0;

  for (const hit of hits) {
    const isRemoved = removed(hit.sessionId);
    if (isRemoved) {
      removedHits++;
      continue;
    }

    let group = groupMap.get(hit.sessionId);
    if (!group) {
      group = {
        sessionId: hit.sessionId,
        machine: hit.machine,
        removed: false,
        best: 0,
        latest: 0,
        hits: [],
      };
      groupMap.set(hit.sessionId, group);
    }

    group.hits.push(hit);
    group.best = Math.max(group.best, hit.score);
    group.latest = Math.max(group.latest, hit.ts);
  }

  const groups = Array.from(groupMap.values());

  // Sort hits within each group: by score desc, then ts desc
  for (const group of groups) {
    group.hits.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      return b.ts - a.ts;
    });
  }

  // Sort groups: by best score desc, then latest ts desc
  groups.sort((a, b) => {
    if (a.best !== b.best) return b.best - a.best;
    return b.latest - a.latest;
  });

  return { groups, removedHits };
}

/**
 * Merges a search event into results (spec 5.5, streaming).
 * - Ignores events with different id
 * - Adds hits to their groups or creates new groups; `removed` says which sessions are in the Trash, so a new group
 *   of a removed session (Include removed on) is tagged like groupHits' are
 * - keep: the selected hit's key. Its group and the groups above it keep their place and their rows' order (new hits
 *   go after their rows), so the rows above the selection don't jump; new groups go below, in rank order
 */
export function mergeEvent(
  r: SearchResults,
  e: SearchEvent,
  keep?: string,
  removed: (sessionId: string) => boolean = () => false
): SearchResults {
  if (r.id !== e.id) return r;

  const keepIdx = keep ? r.groups.findIndex((g) => g.hits.some((h) => h.key === keep)) : -1;
  const held = new Set(r.groups.slice(0, keepIdx + 1));
  const groupMap = new Map<string, SearchGroup>(r.groups.map((g) => [g.sessionId, g]));
  const newGroups: SearchGroup[] = [];
  for (const hit of e.hits) {
    let group = groupMap.get(hit.sessionId);
    if (!group) {
      group = { sessionId: hit.sessionId, machine: hit.machine, removed: removed(hit.sessionId), best: 0, latest: 0, hits: [] };
      groupMap.set(hit.sessionId, group);
      newGroups.push(group);
    }
    group.hits.push(hit);
    group.best = Math.max(group.best, hit.score);
    group.latest = Math.max(group.latest, hit.ts);
  }

  const rank = (a: SearchGroup, b: SearchGroup) => (a.best !== b.best ? b.best - a.best : b.latest - a.latest);
  for (const group of groupMap.values()) {
    if (!held.has(group)) group.hits.sort((a, b) => (a.score !== b.score ? b.score - a.score : b.ts - a.ts));
  }
  const below = [...r.groups.slice(keepIdx + 1), ...newGroups].sort(rank);
  const groups = [...r.groups.slice(0, keepIdx + 1), ...below];

  return {
    id: r.id,
    groups,
    removedHits: r.removedHits + e.removedHits,
    capped: r.capped || e.capped || false,
    machines: {
      ...r.machines,
      [e.machine]: e.status,
    },
  };
}

/**
 * Paging the thread back to a target (search spec 5.6; a to-do's message): 'here' once it can be shown, 'older' to
 * load the page before, 'gone' to give up (it isn't in the thread), 'wait' until the next fetch. `items` is what's
 * loaded, oldest first; `more`: older items exist.
 * - An id target is here once loaded. Not loaded: older while the oldest loaded item is no older than it (on a tie the
 *   id may be on the page before), gone at the first item or once older items are loaded, and waits when it's newer
 *   than the newest loaded (the next newest page brings it).
 * - A time-only target (a transcript hit) is here once the oldest loaded item is no newer than it, or at the first.
 */
export function pageTarget(t: { id?: string; ts?: number }, items: { id: string; ts: number }[], more: boolean): 'here' | 'older' | 'gone' | 'wait' {
  const first = items[0], last = items.at(-1);
  if (!first || !last) return 'wait'; // nothing loaded yet
  if (t.id !== undefined) {
    if (items.some((i) => i.id === t.id)) return 'here';
    if (t.ts !== undefined && t.ts > last.ts) return 'wait';
    if (!more || (t.ts !== undefined && first.ts < t.ts)) return 'gone';
    return 'older';
  }
  return t.ts === undefined || !more || first.ts <= t.ts ? 'here' : 'older';
}
