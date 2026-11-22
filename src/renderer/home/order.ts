// The home feed's grouping, ordering and folding (spec 5.3, 5.10). Pure: no DOM, window or IPC.
import type { Ask, FeedEntry, Session, ThreadItem } from '../../shared/types';

export type SortOrder = 'oldest' | 'newest';

export type FeedRow =
  | { kind: 'need'; ask: Ask }
  | { kind: 'done'; ask: Ask; receipt: string }
  | { kind: 'update'; entry: FeedEntry; isNew: boolean }
  | { kind: 'turn'; entry: FeedEntry }
  | { kind: 'turns'; sessionId: string; entries: FeedEntry[] }
  | { kind: 'history'; what: 'answered' | 'handled' | 'terminal' | 'sent' | 'gap'; ts: number; sessionId: string | null; ask?: Ask; item?: ThreadItem };

export interface FeedGroups { needs: FeedRow[]; fresh: FeedRow[]; earlier: FeedRow[]; yesterday: FeedRow[] }

/** Today's and yesterday's local midnights; calendar arithmetic, so a 23- or 25-hour day is right. */
export function dayStarts(now: number): { today: number; yesterday: number } {
  const d = new Date(now);
  const [y, m, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
  return { today: new Date(y, m, day).getTime(), yesterday: new Date(y, m, day - 1).getTime() };
}

const trashedIds = (sessions: Session[]) => new Set(sessions.filter(s => s.trashedAt).map(s => s.id));

/** The open asks whose agent isn't trashed. Machine asks have no session and stay. */
export function openNeeds(asks: Ask[], sessions: Session[]): Ask[] {
  const trashed = trashedIds(sessions);
  return asks.filter(a => a.state === 'open' && !(a.sessionId && trashed.has(a.sessionId)));
}

const byNeed = (sortOrder: SortOrder) => (x: Ask, y: Ask) =>
  Number(y.blocked) - Number(x.blocked) || (sortOrder === 'oldest' ? x.since - y.since : y.since - x.since);

/** Blocked first, then the ones that went ahead; by `since` in the sort order within each. */
export function needsOrder(asks: Ask[], sortOrder: SortOrder): Ask[] {
  return [...asks].sort(byNeed(sortOrder));
}

/** Focus's queue ignores the sort toggle. */
export function focusQueue(asks: Ask[]): Ask[] {
  return needsOrder(asks, 'oldest');
}

export function isNew(entry: FeedEntry, session: Session, homeSeenAt: number | undefined): boolean {
  const { mark, ts } = entry.item;
  if (mark !== 'update' && mark !== 'turn-end') return false;
  if (session.muted && mark === 'turn-end') return false;
  return ts > (homeSeenAt ?? 0) && ts > (session.seenAt ?? 0);
}

const rowTs = (r: FeedRow): number => {
  switch (r.kind) {
    case 'need': case 'done': return r.ask.since;
    case 'update': case 'turn': return r.entry.item.ts;
    case 'turns': return r.entries[0]!.item.ts;
    case 'history': return r.ts;
  }
};

/** Sort by time, then fold each run of 2+ consecutive `turn` rows of one agent into a `turns` row. */
function sortAndFold(rows: FeedRow[], sortOrder: SortOrder): FeedRow[] {
  const sign = sortOrder === 'oldest' ? 1 : -1;
  const out: FeedRow[] = [];
  let run: FeedEntry[] = [];
  const flush = () => {
    if (run.length === 1) out.push({ kind: 'turn', entry: run[0]! });
    else if (run.length > 1) out.push({ kind: 'turns', sessionId: run[0]!.item.sessionId, entries: run });
    run = [];
  };
  for (const r of [...rows].sort((x, y) => sign * (rowTs(x) - rowTs(y)))) {
    if (r.kind === 'turn') {
      if (run.length && run[0]!.item.sessionId !== r.entry.item.sessionId) flush();
      run.push(r.entry);
    } else {
      flush();
      out.push(r);
    }
  }
  flush();
  return out;
}

const CLOSED: Record<Exclude<Ask['state'], 'open'>, 'answered' | 'handled' | 'terminal'> = {
  answered: 'answered', handled: 'handled', 'answered-in-terminal': 'terminal'
};

export function groupFeed(o: {
  asks: Ask[]; entries: FeedEntry[]; sessions: Session[]; now: number; homeSeenAt?: number; sortOrder: SortOrder;
  /** This visit's answers: askId → receipt line. */
  visit: Map<string, string>;
}): FeedGroups {
  const { today, yesterday } = dayStarts(o.now);
  const live = new Map(o.sessions.filter(s => !s.trashedAt).map(s => [s.id, s]));
  const askItems = new Set(o.asks.map(a => a.itemId).filter(Boolean));

  // 1. Only shown agents, only since yesterday, and no turn-end that is itself an ask.
  const entries = o.entries.filter(e =>
    live.has(e.item.sessionId) && e.item.ts >= yesterday && !(e.item.mark === 'turn-end' && askItems.has(e.item.id)));

  // 2. Needs you: open asks, and this visit's answers in place.
  const trashed = trashedIds(o.sessions);
  const needs = [
    ...openNeeds(o.asks, o.sessions).filter(a => !o.visit.has(a.id)),
    ...o.asks.filter(a => o.visit.has(a.id) && !(a.sessionId && trashed.has(a.sessionId)))
  ].sort(byNeed(o.sortOrder)).map((a): FeedRow => {
    const receipt = o.visit.get(a.id);
    return receipt === undefined ? { kind: 'need', ask: a } : { kind: 'done', ask: a, receipt };
  });

  // 3-5. New rows go to fresh; everything else by time into earlier or yesterday.
  const fresh: FeedRow[] = [];
  const older: FeedRow[] = [];
  const receiptFor = new Map<string, ThreadItem>(); // askId → its newest receipt
  for (const e of entries) {
    const { item } = e;
    if (item.kind === 'receipt' && item.askId && (receiptFor.get(item.askId)?.ts ?? -Infinity) < item.ts) receiptFor.set(item.askId, item);
  }
  const histAsks = o.asks.filter(a =>
    a.state !== 'open' && !o.visit.has(a.id) && a.kind !== 'machine' && a.closedAt !== null && a.closedAt >= yesterday &&
    a.sessionId !== null && live.has(a.sessionId));
  // A receipt shows once: as its closed ask's row, as the visit's done row, or on its own.
  const askedFor = new Set([...histAsks.map(a => a.id), ...o.visit.keys()]);
  for (const a of histAsks) {
    const what = CLOSED[a.state as Exclude<Ask['state'], 'open'>];
    const item = what === 'answered' ? receiptFor.get(a.id) : undefined;
    older.push({ kind: 'history', what, ts: a.closedAt!, sessionId: a.sessionId, ask: a, ...(item && { item }) });
  }
  for (const e of entries) {
    const { item } = e;
    const s = live.get(item.sessionId)!;
    if (item.mark === 'update' || item.mark === 'turn-end') {
      const nu = isNew(e, s, o.homeSeenAt);
      const row: FeedRow = item.mark === 'update' ? { kind: 'update', entry: e, isNew: nu } : { kind: 'turn', entry: e };
      (nu ? fresh : older).push(row);
    } else if (item.kind === 'receipt') {
      if (item.askId && askedFor.has(item.askId)) continue;
      const ask = item.askId ? o.asks.find(a => a.id === item.askId) : undefined;
      older.push({ kind: 'history', what: item.askId ? 'answered' : 'sent', ts: item.ts, sessionId: item.sessionId, item, ...(ask && { ask }) });
    } else if (item.kind === 'gap') {
      older.push({ kind: 'history', what: 'gap', ts: item.ts, sessionId: item.sessionId, item });
    }
  }

  // 6. Sort and fold.
  return {
    needs,
    fresh: sortAndFold(fresh, o.sortOrder),
    earlier: sortAndFold(older.filter(r => rowTs(r) >= today), o.sortOrder),
    yesterday: sortAndFold(older.filter(r => rowTs(r) < today), o.sortOrder)
  };
}
