import { describe, it, expect, vi } from 'vitest';
import type { SearchResults, SearchGroup, SearchHit } from '../../../src/shared/search.js';
import { rows, move, rememberPure as remember, setSearch, getState, onChange, cancel, type Row } from '../../../src/renderer/search/state.js';
import { DEFAULT_FILTERS } from '../../../src/shared/search.js';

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

// `%` in quick open types the words and the filters together (search spec 5.1). Outside a window the IPC is the
// state's own empty stub, so this checks the state, not a search.
describe('setSearch', () => {
  it('sets the filters and the query, and searches once, 150 ms later', async () => {
    vi.useFakeTimers();
    try {
      cancel();
      const ids: number[] = [];
      const off = onChange((st) => { if (st.results) ids.push(st.results.id); });
      const filters = { ...DEFAULT_FILTERS, machine: 'build-box' };
      setSearch('rat', filters);
      setSearch('rate', filters);
      filters.machine = 'local'; // the state keeps its own copy
      expect(getState()).toMatchObject({ query: 'rate', filters: { ...DEFAULT_FILTERS, machine: 'build-box' }, results: null });
      await vi.advanceTimersByTimeAsync(149);
      expect(ids).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(ids).toEqual([1]);
      off();
    } finally {
      cancel();
      vi.useRealTimers();
    }
  });
});
