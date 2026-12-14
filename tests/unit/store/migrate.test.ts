// Migrations 5 (home feed: items.mark, sessions.seen_at, the items_ts index), 6 (search: the items_fts index) and 7
// (thread images: items.images) and 8 (archiving: sessions.archived_at), on databases older builds left behind.
import { describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '../../../src/main/store/db';

/** The version a fresh or migrated database ends at. */
const LATEST = 9;

const userVersion = (db: DatabaseSync) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

/**
 * A database at `version` holding only sessions and items, in their v1 columns (plus trashed_at from 4 on, and
 * seen_at, mark and items_ts from 5 on).
 */
function oldDb(version: number): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'switchboard-migrate-'));
  const path = join(dir, 'old.db');
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, machine TEXT NOT NULL, name TEXT NOT NULL, cwd TEXT NOT NULL, transcript_path TEXT NOT NULL,
      pid INTEGER, status TEXT NOT NULL, target_kind TEXT NOT NULL, target_machine TEXT, target_pane TEXT,
      target_label TEXT, muted INTEGER NOT NULL, last_activity INTEGER NOT NULL
      ${version >= 4 ? ', trashed_at INTEGER' : ''}
      ${version >= 5 ? ', seen_at INTEGER NOT NULL DEFAULT 0' : ''}
    );
    CREATE TABLE items (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, text TEXT NOT NULL,
      source TEXT, ask_id TEXT, review_id TEXT
      ${version >= 5 ? ', mark TEXT' : ''}
    );
    ${version >= 5 ? 'CREATE INDEX items_ts ON items(ts);' : ''}
    INSERT INTO sessions (id, machine, name, cwd, transcript_path, pid, status, target_kind, muted, last_activity)
      VALUES ('api-7a', 'local', 'api-7a', '/Users/me/Projects/demo/api', '/Users/me/.claude/projects/demo/api-7a.jsonl',
              NULL, 'idle', 'none', 0, 4200);
    INSERT INTO items (id, session_id, kind, ts, text) VALUES ('i1', 'api-7a', 'agent', 4100, 'Totals match last month.');
    PRAGMA user_version = ${version};
  `);
  db.close();
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe('migration 5', () => {
  for (const version of [3, 4]) {
    test(`a version ${version} database opens at the latest version, with seen_at = last_activity and mark null on old rows`, () => {
      const { path, cleanup } = oldDb(version);
      try {
        const db = openDb(path);
        expect(userVersion(db)).toBe(LATEST);
        expect(columns(db, 'sessions')).toEqual(expect.arrayContaining(['trashed_at', 'seen_at']));
        expect(columns(db, 'items')).toContain('mark');
        expect(db.prepare("SELECT seen_at, last_activity FROM sessions WHERE id = 'api-7a'").get()).toEqual({ seen_at: 4200, last_activity: 4200 });
        expect(db.prepare("SELECT mark FROM items WHERE id = 'i1'").get()).toEqual({ mark: null });
        const indexes = (db.prepare('PRAGMA index_list(items)').all() as { name: string }[]).map((i) => i.name);
        expect(indexes).toContain('items_ts');
        db.close();
      } finally {
        cleanup();
      }
    });
  }

  test('a step that fails rolls the whole migration back, and the next start runs it', () => {
    const { path, cleanup } = oldDb(4);
    try {
      // An index already named items_ts makes the step's last statement fail, after mark and seen_at were added.
      let db = new DatabaseSync(path);
      db.exec('CREATE INDEX items_ts ON items(id)');
      db.close();
      expect(() => openDb(path)).toThrow(/items_ts/);
      db = new DatabaseSync(path);
      expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
      expect(columns(db, 'items')).not.toContain('mark');
      expect(columns(db, 'sessions')).not.toContain('seen_at');
      db.exec('DROP INDEX items_ts');
      db.close();
      db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      db.close();
    } finally {
      cleanup();
    }
  });
});

describe('migration 6', () => {
  /** A v5 database holding one item of each stored kind, every one saying "word". */
  function v5WithKinds() {
    const old = oldDb(5);
    const db = new DatabaseSync(old.path);
    db.exec(`
      INSERT INTO items (id, session_id, kind, ts, text) VALUES
        ('a1', 'api-7a', 'agent', 5000, 'The word is ready.'),
        ('u1', 'api-7a', 'user', 5100, 'Say the word.'),
        ('t1', 'api-7a', 'tools', 5200, 'Ran 1 tool: word'),
        ('r1', 'api-7a', 'receipt', 5300, 'word receipt');
    `);
    db.close();
    return old;
  }

  const ftsIds = (db: DatabaseSync, match: string) =>
    (db.prepare('SELECT i.id FROM items_fts JOIN items i ON i.rowid = items_fts.rowid WHERE items_fts MATCH ? ORDER BY i.id')
      .all(match) as { id: string }[]).map((r) => r.id);

  test('a v5 database with agent, user, tools and receipt items opens at the latest version, indexing only agent and user', () => {
    const { path, cleanup } = v5WithKinds();
    try {
      const db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      const rowids = db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH 'word'").all() as { rowid: number }[];
      expect(rowids).toHaveLength(2);
      expect(ftsIds(db, 'word')).toEqual(['a1', 'u1']);
      // The old agent row from oldDb is indexed too.
      expect(ftsIds(db, 'totals')).toEqual(['i1']);
      expect((db.prepare("SELECT term, doc FROM items_vocab WHERE term = 'word'").get())).toEqual({ term: 'word', doc: 2 });
      db.close();
    } finally {
      cleanup();
    }
  });

  test('a fresh database is at the latest version with the index and its triggers', () => {
    const db = openDb(':memory:');
    expect(userVersion(db)).toBe(LATEST);
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'items_fts%' OR name = 'items_vocab'").all() as { name: string }[])
      .map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['items_fts', 'items_vocab', 'items_fts_ai', 'items_fts_ad']));
    db.close();
  });

  test('a step that fails rolls migration 6 back, and the next start runs it', () => {
    const { path, cleanup } = v5WithKinds();
    try {
      // A table already named items_vocab makes the step's second statement fail, after items_fts was created.
      let db = new DatabaseSync(path);
      db.exec('CREATE TABLE items_vocab (x)');
      db.close();
      expect(() => openDb(path)).toThrow(/items_vocab/);
      db = new DatabaseSync(path);
      expect(userVersion(db)).toBe(5);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'items_fts'").get()).toBeUndefined();
      db.exec('DROP TABLE items_vocab');
      db.close();
      db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      expect(ftsIds(db, 'word')).toEqual(['a1', 'u1']);
      db.close();
    } finally {
      cleanup();
    }
  });
});

describe('migration 7', () => {
  test('a v6 database gets items.images, null on old rows', () => {
    const { path, cleanup } = oldDb(5);
    try {
      const db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      expect(columns(db, 'items')).toContain('images');
      expect(db.prepare("SELECT images FROM items WHERE id = 'i1'").get()).toEqual({ images: null });
      db.close();
    } finally {
      cleanup();
    }
  });
});

describe('migration 8', () => {
  test('a v7 database gets sessions.archived_at, null on old rows', () => {
    const { path, cleanup } = oldDb(5);
    try {
      const db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      expect(db.prepare("SELECT archived_at FROM sessions WHERE id = 'api-7a'").get()).toEqual({ archived_at: null });
      db.close();
    } finally {
      cleanup();
    }
  });
});

describe('migration 9', () => {
  test('a step that fails rolls migration 9 back, and the next start runs it', () => {
    const { path, cleanup } = oldDb(5);
    try {
      // A table already named badges makes the step's third CREATE fail, after points_days and points_sessions.
      let db = new DatabaseSync(path);
      db.exec('CREATE TABLE badges (x)');
      db.close();
      expect(() => openDb(path)).toThrow(/badges/);
      db = new DatabaseSync(path);
      expect(userVersion(db)).toBe(8);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'points_days'").get()).toBeUndefined();
      db.exec('DROP TABLE badges');
      db.close();
      db = openDb(path);
      expect(userVersion(db)).toBe(LATEST);
      db.close();
    } finally {
      cleanup();
    }
  });
});
