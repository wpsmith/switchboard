// Points store (migration 9): points_days, points_sessions, badges.
// No mocks: an in-memory SQLite database.
import { describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../../src/main/store/db';
import { pointsStore } from '../../../src/main/store/points';
import { Repo } from '../../../src/main/store/repo';
import { pruneRetention } from '../../../src/main/store/retention';

const userVersion = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[]);

describe('migration 9', () => {
  test('creates the three tables and user_version is 9', () => {
    const db = openDb(':memory:');

    expect(userVersion(db)).toBe(9);

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[];
    const tableNames = tables.map(t => t.name);
    expect(tableNames).toContain('points_days');
    expect(tableNames).toContain('points_sessions');
    expect(tableNames).toContain('badges');
  });

  test('no column holds text beyond ids and dates', () => {
    const db = openDb(':memory:');

    const daysCols = columns(db, 'points_days');
    const textCols = daysCols.filter(c => c.type === 'TEXT').map(c => c.name);
    expect(textCols).toEqual(['day']);

    const sessionsCols = columns(db, 'points_sessions');
    const sessionsTextCols = sessionsCols.filter(c => c.type === 'TEXT').map(c => c.name);
    expect(sessionsTextCols).toEqual(['session_id']);

    const badgesCols = columns(db, 'badges');
    const badgesTextCols = badgesCols.filter(c => c.type === 'TEXT').map(c => c.name);
    expect(badgesTextCols.sort()).toEqual(['id', 'scope'].sort());
  });
});

describe('retention', () => {
  test('leaves points tables alone', () => {
    const db = openDb(':memory:');
    const repo = new Repo(db);
    const store = pointsStore(db);

    // Add some points data
    store.response('2026-12-11', 'sess-1', true);
    store.raised('2026-12-11');
    store.badge('first-cup', 'you', Date.now());

    const daysBefore = store.days();
    const sessionsBefore = store.sessions();
    const badgesBefore = store.badges();

    // Run retention with aggressive pruning (1 day, far future)
    const farFuture = Date.now() + 365 * 86_400_000;
    pruneRetention(repo, 1, farFuture);

    // Points data unchanged
    expect(store.days()).toEqual(daysBefore);
    expect(store.sessions()).toEqual(sessionsBefore);
    expect(store.badges()).toEqual(badgesBefore);
  });
});

describe('pointsStore', () => {
  test('response, raised, wait and turn accumulate correctly; wait keeps max', () => {
    const db = openDb(':memory:');
    const store = pointsStore(db);

    // Day 1: responses and waits
    store.response('2026-12-11', 'sess-1', true);
    store.response('2026-12-11', 'sess-1', false);
    store.raised('2026-12-11');
    store.raised('2026-12-11');
    store.wait('2026-12-11', 5000);
    store.wait('2026-12-11', 8000); // longer, should update
    store.wait('2026-12-11', 3000); // shorter, last: it mustn't replace the longest (MAX, not last)

    // Session activity
    store.turn('sess-1');
    store.turn('sess-1');

    // Another session
    store.response('2026-12-11', 'sess-2', true);
    store.turn('sess-2');

    const days = store.days();
    expect(days).toHaveLength(1);
    expect(days[0]).toEqual({
      day: '2026-12-11',
      responses: 3,
      quick: 2,
      raised: 2,
      longestWaitMs: 8000
    });

    const sessions = store.sessions();
    expect(sessions['sess-1']).toEqual({ responses: 2, quick: 1, turns: 2 });
    expect(sessions['sess-2']).toEqual({ responses: 1, quick: 1, turns: 1 });
  });

  test('badge earned once; second call returns false', () => {
    const db = openDb(':memory:');
    const store = pointsStore(db);

    const now = Date.now();

    // First time earning
    expect(store.badge('first-cup', 'you', now)).toBe(true);

    // Second time (PRIMARY KEY constraint)
    expect(store.badge('first-cup', 'you', now + 1000)).toBe(false);

    // Different scope, same badge id - should work
    expect(store.badge('first-cup', 'regular:theme-1:reg-1', now)).toBe(true);

    const badges = store.badges();
    expect(badges).toHaveLength(2);
    expect(badges.map(b => ({ id: b.id, scope: b.scope })).sort((a, b) => a.scope.localeCompare(b.scope))).toEqual([
      { id: 'first-cup', scope: 'regular:theme-1:reg-1' },
      { id: 'first-cup', scope: 'you' }
    ]);
  });

  test('badge reports only "already earned" as false; any other failure throws', () => {
    const db = openDb(':memory:');
    const store = pointsStore(db);
    db.exec('DROP TABLE badges'); // a broken database, not a duplicate
    expect(() => store.badge('first-cup', 'you', Date.now())).toThrow();
  });

  test('reset empties all three tables', () => {
    const db = openDb(':memory:');
    const store = pointsStore(db);

    // Add data to all tables
    store.response('2026-12-11', 'sess-1', true);
    store.response('2026-12-12', 'sess-2', false);
    store.raised('2026-12-11');
    store.wait('2026-12-11', 5000);
    store.turn('sess-1');
    store.badge('first-cup', 'you', Date.now());
    store.badge('century', 'you', Date.now());

    expect(store.days().length).toBeGreaterThan(0);
    expect(Object.keys(store.sessions()).length).toBeGreaterThan(0);
    expect(store.badges().length).toBeGreaterThan(0);

    // Reset
    store.reset();

    // All empty
    expect(store.days()).toEqual([]);
    expect(store.sessions()).toEqual({});
    expect(store.badges()).toEqual([]);
  });
});
