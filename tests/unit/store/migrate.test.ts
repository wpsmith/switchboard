// Migration 5 (home feed): items.mark, sessions.seen_at and the items_ts index, on databases older builds left behind.
import { describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '../../../src/main/store/db';

/** A database at `version` holding only sessions and items, in their v1 columns (plus trashed_at from 4 on). */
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
    );
    CREATE TABLE items (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, text TEXT NOT NULL,
      source TEXT, ask_id TEXT, review_id TEXT
    );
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
    test(`a version ${version} database opens at version 5, with seen_at = last_activity and mark null on old rows`, () => {
      const { path, cleanup } = oldDb(version);
      try {
        const db = openDb(path);
        expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(5);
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
      expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(5);
      db.close();
    } finally {
      cleanup();
    }
  });
});
