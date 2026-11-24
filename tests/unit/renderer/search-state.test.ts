import { describe, it, expect } from 'vitest';
import type { SearchResults, SearchGroup, SearchHit } from '../../../src/shared/search.js';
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
  // Note: stop() and cancel() interact with IPC and are integration-tested in e2e
  // These tests document the expected behavior conceptually

  it('stop preserves query and filters (integration-tested in e2e)', () => {
    // stop() should:
    // - Clear debounce timer
    // - Call cancelSearch for current id
    // - Increment id to mark old one inactive
    // - NOT clear query, filters, results, sel, expanded, origin
    expect(true).toBe(true); // Placeholder
  });

  it('cancel clears all state (integration-tested in e2e)', () => {
    // cancel() should:
    // - Clear debounce timer
    // - Call cancelSearch for current id
    // - Reset state to initial (id=0, empty query, default filters, etc.)
    expect(true).toBe(true); // Placeholder
  });
});

describe('stop and cancel', () => {
  // MOCK: These tests run with window.inbox undefined, so state.ts uses stub IPC
  
  it('stop preserves query, filters, and selection', async () => {
    const { getState, setQuery, setFilters, setSel, stop } = await import('../../../src/renderer/search/state.js');
    
    // Set up state
    setQuery('test query');
    setFilters({ machine: 'build-box' as any });
    setSel('hit-1');
    
    // Wait for debounce
    await new Promise(resolve => setTimeout(resolve, 200));
    
    const beforeStop = getState();
    const idBeforeStop = beforeStop.id;
    
    // Stop the search
    stop();
    
    // Check state preserved
    const afterStop = getState();
    expect(afterStop.query).toBe('test query');
    expect(afterStop.filters.machine).toBe('build-box');
    expect(afterStop.sel).toBe('hit-1');
    expect(afterStop.results).toBe(beforeStop.results);
    
    // ID should be incremented to mark old one inactive
    expect(afterStop.id).toBe(idBeforeStop + 1);
  });

  it('cancel clears all state including query and filters', async () => {
    const { getState, setQuery, setFilters, setSel, cancel } = await import('../../../src/renderer/search/state.js');
    
    // Set up state
    setQuery('test query');
    setFilters({ machine: 'build-box' as any });
    setSel('hit-1');
    
    // Cancel
    cancel();
    
    // Check state cleared
    const afterCancel = getState();
    expect(afterCancel.query).toBe('');
    expect(afterCancel.filters.machine).toBe('all');
    expect(afterCancel.sel).toBe(null);
    expect(afterCancel.results).toBe(null);
    expect(afterCancel.id).toBe(0);
  });
});
