import { describe, expect, test } from 'vitest';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import type { ThreadItem, Session, Ask, SavedAnswer, Review } from '../../../src/shared/types';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

describe('Repo', () => {
  function tempDb() {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-test-'));
    const path = join(dir, 'test.db');
    const db = openDb(path);
    const repo = new Repo(db);
    return { path, db, repo, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  test('adding same item twice inserts 1', () => {
    const { repo, cleanup } = tempDb();
    try {
      const item: ThreadItem = {
        id: 'item-1',
        sessionId: 'session-1',
        kind: 'agent',
        ts: Date.now(),
        text: 'Hello world'
      };
      const inserted1 = repo.addItems([item]);
      const inserted2 = repo.addItems([item]);
      expect(inserted1).toBe(1);
      expect(inserted2).toBe(0);
    } finally {
      cleanup();
    }
  });

  test('thread comes back in ts order', () => {
    const { repo, cleanup } = tempDb();
    try {
      const items: ThreadItem[] = [
        { id: 'item-3', sessionId: 'session-1', kind: 'agent', ts: 3000, text: 'Third' },
        { id: 'item-1', sessionId: 'session-1', kind: 'agent', ts: 1000, text: 'First' },
        { id: 'item-2', sessionId: 'session-1', kind: 'agent', ts: 2000, text: 'Second' }
      ];
      repo.addItems(items);
      const thread = repo.thread('session-1');
      expect(thread.map(i => i.id)).toEqual(['item-1', 'item-2', 'item-3']);
    } finally {
      cleanup();
    }
  });

  test('thread is the newest page, oldest first; before pages back to the start', () => {
    const { repo, cleanup } = tempDb();
    try {
      const items: ThreadItem[] = Array.from({ length: 600 }, (_, n) => ({ id: `i${n}`, sessionId: 's', kind: 'agent', ts: 1000 + n, text: `${n}` }));
      repo.addItems([...items].reverse());
      const last = repo.thread('s');
      expect(last.map(i => i.id)).toEqual(items.slice(100).map(i => i.id));
      expect(repo.thread('s', 500, last[0].id).map(i => i.id)).toEqual(items.slice(0, 100).map(i => i.id));
      expect(repo.thread('s', 500, 'i0')).toEqual([]);
      expect(repo.thread('s', 500, 'gone')).toEqual([]);
    } finally {
      cleanup();
    }
  });

  test('equal timestamps keep insertion order, across a page boundary too', () => {
    const { repo, cleanup } = tempDb();
    try {
      repo.addItems(['a', 'b', 'c', 'd', 'e'].map(id => ({ id, sessionId: 's', kind: 'agent' as const, ts: 5, text: id })));
      const page = repo.thread('s', 2);
      expect(page.map(i => i.id)).toEqual(['d', 'e']);
      expect(repo.thread('s', 2, 'd').map(i => i.id)).toEqual(['b', 'c']);
      expect(repo.thread('s', 2, 'b').map(i => i.id)).toEqual(['a']);
    } finally {
      cleanup();
    }
  });

  test('offset defaults to 0 and persists', () => {
    const { path, db, repo, cleanup } = tempDb();
    try {
      expect(repo.offset('transcript.jsonl', 'local')).toBe(0);
      repo.setOffset('transcript.jsonl', 'local', 1234);
      expect(repo.offset('transcript.jsonl', 'local')).toBe(1234);

      // Reopen the database
      db.close();
      const db2 = openDb(path);
      const repo2 = new Repo(db2);
      expect(repo2.offset('transcript.jsonl', 'local')).toBe(1234);
      db2.close();
    } finally {
      cleanup();
    }
  });

  test('toggleTodo adds first time, removes second time', () => {
    const { repo, cleanup } = tempDb();
    try {
      const now = Date.now();
      repo.toggleTodo('item-1', 'session-1', now);
      let todos = repo.todos();
      expect(todos).toHaveLength(1);
      expect(todos[0].itemId).toBe('item-1');
      expect(todos[0].sessionId).toBe('session-1');

      repo.toggleTodo('item-1', 'session-1', now + 1000);
      todos = repo.todos();
      expect(todos).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  test('searchSaved matches question, answer, session name case-insensitively', () => {
    const { repo, cleanup } = tempDb();
    try {
      const saved: SavedAnswer[] = [
        {
          id: 'save-1',
          askId: 'ask-1',
          question: 'What port should I use?',
          answer: '8080',
          sessionName: 'my-session',
          savedAt: Date.now()
        },
        {
          id: 'save-2',
          askId: 'ask-2',
          question: 'How do I connect?',
          answer: 'Use port 3000',
          sessionName: 'another',
          savedAt: Date.now()
        },
        {
          id: 'save-3',
          askId: 'ask-3',
          question: 'Where is the file?',
          answer: 'In the docs',
          sessionName: 'Port-Session',
          savedAt: Date.now()
        }
      ];
      saved.forEach(s => repo.saveAnswer(s));

      const results = repo.searchSaved('port');
      expect(results).toHaveLength(3);
      expect(results.map(r => r.id).sort()).toEqual(['save-1', 'save-2', 'save-3']);

      const results2 = repo.searchSaved('PORT');
      expect(results2).toHaveLength(3);
    } finally {
      cleanup();
    }
  });

  test('settings() holds only app state: preferences in a patch are ignored (they live in settings.json)', () => {
    const { repo, cleanup } = tempDb();
    try {
      expect(repo.settings()).toEqual({});
      repo.updateSettings({ notify: { reminderEveryMin: 15 }, hooksOffered: true });
      repo.updateSettings({ classifier: { provider: 'bedrock', setupDismissed: true }, imported: true });
      expect(repo.settings()).toEqual({ hooksOffered: true, imported: true, classifier: { setupDismissed: true } });
      expect(repo.settingsBlob()).toEqual({ hooksOffered: true, imported: true, classifier: { setupDismissed: true } });
    } finally {
      cleanup();
    }
  });

  test('asks() returns asks in every state, openAsks() only the open ones, both in raise order', () => {
    const { repo, cleanup } = tempDb();
    try {
      const base: Ask = { id: 'a1', sessionId: 's1', machine: 'local', kind: 'text', itemId: 'i1', question: 'q?',
        context: '', options: [], blocked: false, since: 1, state: 'open', answerItemId: null };
      repo.upsertAsk({ ...base, id: 'z0', since: 2 });
      repo.upsertAsk(base);
      repo.upsertAsk({ ...base, id: 'a2', state: 'answered-in-terminal' });
      repo.upsertAsk({ ...base, id: 'a0' }); // same since as a1, raised later
      repo.upsertAsk({ ...base, blocked: true }); // an update keeps a1's place
      expect(repo.asks().map((a) => [a.id, a.state])).toEqual([['a1', 'open'], ['a2', 'answered-in-terminal'], ['a0', 'open'], ['z0', 'open']]);
      expect(repo.openAsks().map((a) => a.id), 'raise order: since, then insertion').toEqual(['a1', 'a0', 'z0']);
    } finally {
      cleanup();
    }
  });

  test('items table has no tool input/output columns', () => {
    const { db, cleanup } = tempDb();
    try {
      const stmt = db.prepare('PRAGMA table_info(items)');
      const columns = stmt.all() as Array<{ name: string }>;
      const columnNames = columns.map(c => c.name);
      expect(columnNames).toEqual(['id', 'session_id', 'kind', 'ts', 'text', 'source', 'ask_id', 'review_id']);
    } finally {
      cleanup();
    }
  });
  test('migration 4 adds sessions.trashed_at to an existing database file, keeping its rows (Task G5)', () => {
    const { path, db, repo, cleanup } = tempDb();
    try {
      const s: Session = {
        id: 's1', machine: 'local', name: 'keeper', cwd: '/tmp/keeper', transcriptPath: '/tmp/keeper/s1.jsonl', pid: null,
        status: 'idle', target: { kind: 'none' }, muted: true, lastActivity: 1_000
      };
      repo.upsertSession(s);
      // Back to the version 3 file an older build left behind.
      db.exec('ALTER TABLE sessions DROP COLUMN trashed_at; PRAGMA user_version = 3;');
      db.close();
      const again = openDb(path);
      expect((again.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(4);
      const r = new Repo(again);
      expect(r.listSessions()).toEqual([{ ...s, trashedAt: null }]);
      r.upsertSession({ ...s, trashedAt: 5_000 });
      expect(r.listSessions()[0].trashedAt).toBe(5_000);
      again.close();
    } finally {
      cleanup();
    }
  });
});
