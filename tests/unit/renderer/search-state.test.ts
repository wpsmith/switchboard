import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SearchResults, SearchGroup, SearchHit, SearchEvent } from '../../../src/shared/search.js';
import { rows, move, rememberPure as remember, type Row } from '../../../src/renderer/search/state.js';

describe('search state pure functions', () => {
  describe('rows', () => {
    const mockGroup = (sessionId: string, hitCount: number): SearchGroup => ({
      sessionId,
      machine: 'local',
      removed: false,
      best: 10,
      latest: Date.now(),
      hits: Array.from({ length: hitCount }, (_, i) => ({
        key: `${sessionId}-hit-${i}`,
        sessionId,
        machine: 'local',
        source: 'message' as const,
        role: 'you' as const,
        ts: Date.now() - i * 1000,
        score: 10 - i,
        snippet: { text: 'test', ranges: [], before: false, after: false },
        itemId: `item-${i}`,
      })),
    });

    it('respects hits-per-group counts for full form (3 hits)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'full');

      // Should have: see-all, head, 3 hits, more (2 more available)
      expect(r.length).toBe(6);
      expect(r[0].type).toBe('see-all');
      expect(r[1].type).toBe('head');
      expect(r[2].type).toBe('hit');
      expect(r[3].type).toBe('hit');
      expect(r[4].type).toBe('hit');
      expect(r[5].type).toBe('more');
    });

    it('shows more row when hits exceed per-group limit', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 6)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'full');

      // Should have: see-all, head, 3 hits, more (3 more available)
      expect(r.length).toBe(6);
      expect(r[5].type).toBe('more');
    });

    it('expands group when in expanded set', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 6)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const expanded = new Set(['session1']);
      const r = rows(results, expanded, 'full');

      // Should show all 6 hits plus see-all and head
      expect(r.length).toBe(8);
      expect(r.filter(row => row.type === 'hit').length).toBe(6);
    });

    it('respects compact form limit (2 hits)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'compact');

      // Compact has no see-all row
      const hitRows = r.filter(row => row.type === 'hit');
      expect(hitRows.length).toBe(2);
    });

    it('respects flat form limit (1 hit)', () => {
      const results: SearchResults = {
        id: 1,
        groups: [mockGroup('session1', 5)],
        removedHits: 0,
        capped: false,
        machines: {},
      };
      const r = rows(results, new Set(), 'flat');

      const hitRows = r.filter(row => row.type === 'hit');
      expect(hitRows.length).toBe(1);
    });
  });

  describe('move', () => {
    const testRows: Row[] = [
      { type: 'see-all', key: 'see-all' },
      { type: 'head', key: 'head-0', groupIdx: 0 },
      { type: 'hit', key: 'hit-0-0', groupIdx: 0, hitIdx: 0 },
      { type: 'hit', key: 'hit-0-1', groupIdx: 0, hitIdx: 1 },
      { type: 'head', key: 'head-1', groupIdx: 1 },
      { type: 'hit', key: 'hit-1-0', groupIdx: 1, hitIdx: 0 },
    ];

    it('moves from null to first selectable row', () => {
      const next = move(null, 1, testRows);
      expect(next).toBe('see-all');
    });

    it('skips header rows when moving down', () => {
      const next = move('see-all', 1, testRows);
      expect(next).toBe('hit-0-0');
    });

    it('skips header rows when moving up', () => {
      const prev = move('hit-1-0', -1, testRows);
      expect(prev).toBe('hit-0-1');
    });

    it('wraps to end when moving up from first', () => {
      const prev = move('see-all', -1, testRows);
      expect(prev).toBe('hit-1-0');
    });

    it('wraps to start when moving down from last', () => {
      const next = move('hit-1-0', 1, testRows);
      expect(next).toBe('see-all');
    });
  });

  describe('remember', () => {
    it('adds query to front of recent list', () => {
      const recent = remember([], 'test query', 5);
      expect(recent).toEqual(['test query']);
    });

    it('deduplicates and moves existing query to front', () => {
      const recent = remember(['old', 'test', 'other'], 'test', 5);
      expect(recent).toEqual(['test', 'old', 'other']);
    });

    it('caps at max length', () => {
      const recent = remember(['a', 'b', 'c', 'd', 'e'], 'new', 5);
      expect(recent).toEqual(['new', 'a', 'b', 'c', 'd']);
      expect(recent.length).toBe(5);
    });

    it('does not add empty queries', () => {
      const recent = remember(['test'], '', 5);
      expect(recent).toEqual(['test']);
    });

    it('trims whitespace before deduplication', () => {
      const recent = remember(['test'], '  test  ', 5);
      expect(recent).toEqual(['test']);
    });
  });

  describe('rows with more', () => {
    it('includes more row when hits exceed limit', () => {
      const mockGroup: SearchGroup = {
        sessionId: 'session1',
        machine: 'local',
        removed: false,
        best: 10,
        latest: Date.now(),
        hits: Array.from({ length: 5 }, (_, i) => ({
          key: `hit-${i}`,
          sessionId: 'session1',
          machine: 'local',
          source: 'message' as const,
          role: 'you' as const,
          ts: Date.now(),
          score: 10,
          snippet: { text: 'test', ranges: [], before: false, after: false },
          itemId: `item-${i}`,
        })),
      };

      const results: SearchResults = {
        id: 1,
        groups: [mockGroup],
        removedHits: 0,
        capped: false,
        machines: {},
      };

      const r = rows(results, new Set(), 'full');
      const moreRow = r.find(row => row.type === 'more');

      expect(moreRow).toBeDefined();
      expect(moreRow?.type).toBe('more');
      if (moreRow?.type === 'more') {
        expect(moreRow.remaining).toBe(2); // 5 total, showing 3
      }
    });
  });
});

describe('stop', () => {
  // MOCK: window.inbox is a stub of the search IPC (search, cancelSearch, onSearchEvent); the real one is
  // Core or FakeCore over Electron IPC. state.ts subscribes at import, so each test re-imports it.
  const hit = (sessionId: string, key: string): SearchHit => ({
    key, sessionId, machine: 'local', source: 'message', role: 'you', ts: 1, score: 1,
    snippet: { text: 'migration', ranges: [[0, 9]], before: false, after: false }, itemId: key,
  });
  let emit: (e: SearchEvent) => void;
  let inbox: { search: ReturnType<typeof vi.fn>; cancelSearch: ReturnType<typeof vi.fn>; onSearchEvent: (cb: (e: SearchEvent) => void) => void };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    inbox = {
      search: vi.fn(async (id: number): Promise<SearchResults> => ({
        id, groups: [{ sessionId: 's1', machine: 'local', removed: false, best: 1, latest: 1, hits: [hit('s1', 'h1')] }],
        removedHits: 0, capped: false, machines: {},
      })),
      cancelSearch: vi.fn(async () => {}),
      onSearchEvent: (cb) => { emit = cb; },
    };
    (globalThis as { window?: unknown }).window = { inbox };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { window?: unknown }).window;
  });

  it('drops events for the stopped search, keeps query, filters and sel, and cancels it', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    await vi.advanceTimersByTimeAsync(150);
    expect(inbox.search).toHaveBeenCalledTimes(1);
    const n = inbox.search.mock.calls[0][0] as number;
    expect(st.getState().results?.id).toBe(n);
    st.setSel('h1');

    const before = st.getState();
    const query = before.query, filters = { ...before.filters }, sel = before.sel, results = before.results;
    st.stop();

    expect(inbox.cancelSearch).toHaveBeenCalledWith(n);
    emit({ id: n, machine: 'local', hits: [hit('s2', 'late')], removedHits: 0, status: { state: 'done', n: 1 } });
    const after = st.getState();
    expect(after.results).toBe(results);
    expect(after.results?.groups.map((g) => g.sessionId)).toEqual(['s1']);
    expect(after.query).toBe(query);
    expect(after.filters).toEqual(filters);
    expect(after.sel).toBe(sel);
  });

  it('cancel clears query, filters, results and sel', async () => {
    const st = await import('../../../src/renderer/search/state.js');
    st.setQuery('migration');
    st.setFilters({ machine: 'build-box' });
    await vi.advanceTimersByTimeAsync(150);
    st.setSel('h1');
    st.cancel();
    const after = st.getState();
    expect(after).toMatchObject({ id: 0, query: '', results: null, sel: null });
    expect(after.filters.machine).toBe('all');
  });
});
