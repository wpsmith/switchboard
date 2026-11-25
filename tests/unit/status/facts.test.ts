import { describe, it, expect, beforeEach } from 'vitest';
import { StatusWatch } from '../../../src/main/status/facts';
import type { StatusUpdateRef } from '../../../src/shared/status';
import type { SessionStatus, MachineState } from '../../../src/shared/types';

describe('StatusWatch', () => {
  let watch: StatusWatch;
  const baseTime = new Date(2026, 10, 25, 14, 5).getTime();

  beforeEach(() => {
    watch = new StatusWatch();
  });

  describe('load', () => {
    it('sets initial state from store with app-start gap', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 60000,
        text: 'update text',
      };
      const lasts = new Map([['session-1', lastRef]]);
      const since = new Map([['session-1', 3]]);

      watch.load(lasts, since, baseTime);

      const facts = watch.facts('session-1');
      expect(facts).toEqual({
        last: lastRef,
        since: 3,
        gap: { reason: 'Switchboard started at 14:05, after that update', at: baseTime },
      });
    });

    it('handles sessions with no last update', () => {
      watch.load(new Map(), new Map(), baseTime);
      const facts = watch.facts('session-1');
      // May be undefined or { since: 0 }
      expect(facts === undefined || facts.since === 0).toBe(true);
    });
  });

  describe('asked', () => {
    it('sets pending', () => {
      watch.asked('session-1', baseTime);
      const facts = watch.facts('session-1');
      expect(facts?.pending).toEqual({ ts: baseTime });
    });
  });

  describe('updated', () => {
    it('sets new last and clears everything', () => {
      // Setup: pending, since, gap, idleAt, busyAfter
      watch.asked('session-1', baseTime - 10000);
      watch.items('session-1', 5);

      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 5000,
        text: 'old update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.status('session-1', 'idle', baseTime - 3000);
      watch.status('session-1', 'busy', baseTime - 2000);

      // Update
      const newRef: StatusUpdateRef = {
        itemId: 'item-2',
        ts: baseTime,
        text: 'new update',
      };
      watch.updated('session-1', newRef);

      const facts = watch.facts('session-1');
      expect(facts).toEqual({
        last: newRef,
        since: 0,
      });
    });
  });

  describe('items', () => {
    it('increments since counter', () => {
      watch.items('session-1', 3);
      expect(watch.facts('session-1')?.since).toBe(3);

      watch.items('session-1', 2);
      expect(watch.facts('session-1')?.since).toBe(5);
    });
  });

  describe('status', () => {
    it('sets idleAt on first idle after last', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.status('session-1', 'idle', baseTime);

      expect(watch.facts('session-1')?.idleAt).toBe(baseTime);
    });

    it('sets idleAt only once', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.status('session-1', 'idle', baseTime);
      watch.status('session-1', 'idle', baseTime + 1000);

      expect(watch.facts('session-1')?.idleAt).toBe(baseTime);
    });

    it('sets busyAfter when busy after idleAt', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.status('session-1', 'idle', baseTime);
      watch.status('session-1', 'busy', baseTime + 1000);

      const facts = watch.facts('session-1');
      expect(facts?.idleAt).toBe(baseTime);
      expect(facts?.busyAfter).toBe(baseTime + 1000);
    });

    it('does not set busyAfter when busy before idleAt', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.status('session-1', 'busy', baseTime);

      expect(watch.facts('session-1')?.busyAfter).toBeUndefined();
    });

    it('sets restart gap when ended and clears pending', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.updated('session-1', lastRef); // Clear the load gap
      watch.asked('session-1', baseTime - 1000);

      watch.status('session-1', 'ended', baseTime);

      const facts = watch.facts('session-1');
      expect(facts?.gap).toEqual({ reason: 'the session restarted at 14:05', at: baseTime });
      expect(facts?.pending).toBeUndefined();
    });

    it('does not set restart gap when ended with no last', () => {
      watch.asked('session-1', baseTime - 1000);
      watch.status('session-1', 'ended', baseTime);

      const facts = watch.facts('session-1');
      expect(facts?.gap).toBeUndefined();
      expect(facts?.pending).toBeUndefined();
    });
  });

  describe('restarted', () => {
    it('sets restart gap', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.updated('session-1', lastRef); // Clear the load gap

      watch.restarted('session-1', baseTime);

      expect(watch.facts('session-1')?.gap).toEqual({
        reason: 'the session restarted at 14:05',
        at: baseTime,
      });
    });

    it('does not overwrite existing gap (first gap wins)', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.restarted('session-1', baseTime);

      const existingGap = watch.facts('session-1')?.gap;
      expect(existingGap?.reason).toContain('Switchboard started');
    });

    it('ignores gap before any last', () => {
      watch.restarted('session-1', baseTime);

      expect(watch.facts('session-1')?.gap).toBeUndefined();
    });
  });

  describe('machine', () => {
    it('sets unreachable gap when not connected', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      // Clear the load gap for this test
      watch.updated('session-1', lastRef);

      watch.machine('cutlass', ['session-1'], 'unreachable', baseTime);

      expect(watch.facts('session-1')?.gap).toEqual({
        reason: 'cutlass was unreachable since 14:05',
        at: baseTime,
      });
    });

    it('completes unreachable gap when connected', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.updated('session-1', lastRef);

      watch.machine('cutlass', ['session-1'], 'unreachable', baseTime - 3000);
      watch.machine('cutlass', ['session-1'], 'connected', baseTime);

      expect(watch.facts('session-1')?.gap).toEqual({
        reason: 'cutlass was unreachable from 14:04 to 14:05',
        at: baseTime - 3000,
      });
    });

    it('does not open new gap when connected', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.updated('session-1', lastRef);

      watch.machine('cutlass', ['session-1'], 'connected', baseTime);

      expect(watch.facts('session-1')?.gap).toBeUndefined();
    });

    it('respects first gap wins across states', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.machine('cutlass', ['session-1'], 'unreachable', baseTime - 2000);

      const existingGap = watch.facts('session-1')?.gap;
      expect(existingGap?.reason).toContain('Switchboard started');
    });

    it('applies to multiple sessions', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(
        new Map([
          ['session-1', lastRef],
          ['session-2', lastRef],
        ]),
        new Map([
          ['session-1', 0],
          ['session-2', 0],
        ]),
        baseTime - 60000
      );
      watch.updated('session-1', lastRef);
      watch.updated('session-2', lastRef);

      watch.machine('cutlass', ['session-1', 'session-2'], 'unreachable', baseTime);

      expect(watch.facts('session-1')?.gap?.reason).toContain('cutlass was unreachable');
      expect(watch.facts('session-2')?.gap?.reason).toContain('cutlass was unreachable');
    });
  });

  describe('followerStopped', () => {
    it('sets follower stopped gap', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);
      watch.updated('session-1', lastRef); // Clear the load gap

      watch.followerStopped('session-1', baseTime);

      expect(watch.facts('session-1')?.gap).toEqual({
        reason: "its transcript wasn't followed from 14:05",
        at: baseTime,
      });
    });

    it('respects first gap wins', () => {
      const lastRef: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update',
      };
      watch.load(new Map([['session-1', lastRef]]), new Map([['session-1', 0]]), baseTime - 60000);

      watch.followerStopped('session-1', baseTime);

      const existingGap = watch.facts('session-1')?.gap;
      expect(existingGap?.reason).toContain('Switchboard started');
    });

    it('ignores gap before any last', () => {
      watch.followerStopped('session-1', baseTime);

      expect(watch.facts('session-1')?.gap).toBeUndefined();
    });
  });

  describe('all', () => {
    it('returns all session facts', () => {
      const lastRef1: StatusUpdateRef = {
        itemId: 'item-1',
        ts: baseTime - 10000,
        text: 'update 1',
      };
      const lastRef2: StatusUpdateRef = {
        itemId: 'item-2',
        ts: baseTime - 5000,
        text: 'update 2',
      };
      watch.load(
        new Map([
          ['session-1', lastRef1],
          ['session-2', lastRef2],
        ]),
        new Map([
          ['session-1', 2],
          ['session-2', 3],
        ]),
        baseTime
      );

      const all = watch.all();

      expect(all['session-1'].last).toEqual(lastRef1);
      expect(all['session-1'].since).toBe(2);
      expect(all['session-2'].last).toEqual(lastRef2);
      expect(all['session-2'].since).toBe(3);
    });
  });
});
