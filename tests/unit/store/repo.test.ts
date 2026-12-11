import { describe, expect, test } from 'vitest';
import { openDb } from '../../../src/main/store/db';
import type { DatabaseSync } from 'node:sqlite';
import { FEED_MAX, FEED_SQL, Repo } from '../../../src/main/store/repo';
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
  }, 30_000); // 600 rows through SQLite and back: CPU-bound, slow when the whole unit suite shares the cores;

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
      repo.updateSettings({ home: { view: 'home' }, homeSeenAt: 7_000 });
      repo.updateSettings({ setup: { checkUpdates: false }, setupOffered: true });
      const state = { hooksOffered: true, imported: true, classifier: { setupDismissed: true }, homeSeenAt: 7_000, setupOffered: true };
      expect(repo.settings()).toEqual(state);
      expect(repo.settingsBlob()).toEqual(state);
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
      expect(columnNames).toEqual(['id', 'session_id', 'kind', 'ts', 'text', 'source', 'ask_id', 'review_id', 'mark', 'images']); // images: references (thread images), never data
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
      db.exec(`DROP TABLE items_vocab; DROP TABLE items_fts; DROP TRIGGER items_fts_ai; DROP TRIGGER items_fts_ad;
               DROP TABLE points_days; DROP TABLE points_sessions; DROP TABLE badges;
               ALTER TABLE sessions DROP COLUMN trashed_at; ALTER TABLE sessions DROP COLUMN seen_at; ALTER TABLE sessions DROP COLUMN archived_at;
               ALTER TABLE items DROP COLUMN mark; ALTER TABLE items DROP COLUMN images; DROP INDEX items_ts; PRAGMA user_version = 3;`);
      db.close();
      const again = openDb(path);
      expect((again.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(9);
      const r = new Repo(again);
      expect(r.listSessions()).toEqual([{ ...s, trashedAt: null, archivedAt: null, seenAt: 1_000 }]);
      r.upsertSession({ ...s, trashedAt: 5_000 });
      expect(r.listSessions()[0].trashedAt).toBe(5_000);
      again.close();
    } finally {
      cleanup();
    }
  });

  // Issue #1: an undefined pid (a background agent) reached node:sqlite's bind and threw "cannot be bound to SQLite parameter 6".
  test('upsertSession stores a null or missing pid as null, and names a missing required field', () => {
    const { repo, cleanup } = tempDb();
    try {
      const s: Session = {
        id: 'bg-1', machine: 'local', name: 'pa-fx-bg', cwd: '/tmp/bg', transcriptPath: '', pid: null,
        status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1_000
      };
      repo.upsertSession(s);
      repo.upsertSession({ ...s, id: 'bg-2', pid: undefined as unknown as null });
      expect(repo.listSessions().map((r) => [r.id, r.pid])).toEqual([['bg-1', null], ['bg-2', null]]);
      expect(() => repo.upsertSession({ ...s, id: 'bg-3', cwd: undefined as unknown as string })).toThrow('upsertSession bg-3: cwd is undefined');
    } finally {
      cleanup();
    }
  });

  describe('home feed (T1)', () => {
    const session = (id: string, extra: Partial<Session> = {}): Session => ({
      id, machine: 'local', name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`,
      pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1_000, ...extra
    });
    const item = (id: string, sessionId: string, kind: ThreadItem['kind'], ts: number, mark?: ThreadItem['mark']): ThreadItem => ({
      id, sessionId, kind, ts, text: `${id} text`, ...(mark && { mark })
    });

    test('seenAt round-trips; a session upserted without it reads back seenAt === lastActivity', () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.upsertSession(session('api-7a', { seenAt: 900, lastActivity: 2_000 }));
        repo.upsertSession(session('docs-91', { lastActivity: 3_000 }));
        const byId = Object.fromEntries(repo.listSessions().map((s) => [s.id, s]));
        expect(byId['api-7a'].seenAt).toBe(900);
        expect(byId['docs-91'].seenAt).toBe(3_000);
      } finally {
        cleanup();
      }
    });

    test('addItems stores a mark; setMark sets and clears it', () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.addItems([item('a', 'api-7a', 'agent', 1, 'update'), item('b', 'api-7a', 'agent', 2)]);
        expect(repo.item('a')?.mark).toBe('update');
        expect(repo.thread('api-7a').map((i) => i.mark)).toEqual(['update', undefined]);
        repo.setMark('b', 'turn-end');
        expect(repo.item('b')?.mark).toBe('turn-end');
        repo.setMark('b', null);
        expect(repo.item('b')?.mark).toBeUndefined();
      } finally {
        cleanup();
      }
    });

    test('feed: marked items, receipts and gaps since the bound, newest first; not unmarked, user, old or trashed items', () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.upsertSession(session('api-7a'));
        repo.upsertSession(session('old-3d', { trashedAt: 50 }));
        repo.addItems([
          item('before', 'api-7a', 'agent', 99, 'update'),
          item('ask', 'api-7a', 'user', 100),
          item('upd', 'api-7a', 'agent', 110, 'update'),
          item('plain', 'api-7a', 'agent', 120),
          item('rcpt', 'api-7a', 'receipt', 130),
          item('gap', 'api-7a', 'gap', 140),
          item('tools', 'api-7a', 'tools', 145),
          item('user2', 'api-7a', 'user', 150),
          item('end', 'api-7a', 'agent', 160, 'turn-end'),
          item('trashed', 'old-3d', 'agent', 170, 'turn-end')
        ]);
        const feed = repo.feed(100);
        expect(feed.map((e) => e.item.id)).toEqual(['end', 'gap', 'rcpt', 'upd']);
        expect(feed.find((e) => e.item.id === 'upd')?.asked?.id).toBe('ask');
        expect(feed.find((e) => e.item.id === 'end')?.asked).toBeUndefined();
        // Each update gets its own session's request; one with no request before it has no asked.
        repo.upsertSession(session('docs-91'));
        repo.addItems([item('d-upd0', 'docs-91', 'agent', 105, 'update'), item('d-ask', 'docs-91', 'user', 112),
          item('d-upd', 'docs-91', 'agent', 115, 'update')]);
        const byId = Object.fromEntries(repo.feed(100).map((e) => [e.item.id, e.asked?.id]));
        expect(byId).toMatchObject({ upd: 'ask', 'd-upd': 'd-ask' });
        expect(byId['d-upd0']).toBeUndefined();
        expect('d-upd0' in byId).toBe(true);
      } finally {
        cleanup();
      }
    });

    test(`feed caps at FEED_MAX (${FEED_MAX}), keeping the newest`, () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.upsertSession(session('api-7a'));
        repo.addItems(Array.from({ length: 600 }, (_, n) => item(`m${n}`, 'api-7a', 'agent', n, 'turn-end')));
        const feed = repo.feed(0);
        expect(feed).toHaveLength(500);
        expect(feed[0].item.id).toBe('m599');
        expect(feed[499].item.id).toBe('m100');
      } finally {
        cleanup();
      }
    });

    test('Review Focus 5: the feed query uses the items_ts index', () => {
      const { db, cleanup } = tempDb();
      try {
        const plan = (db.prepare(`EXPLAIN QUERY PLAN ${FEED_SQL}`).all(0, FEED_MAX) as { detail: string }[]).map((r) => r.detail).join('\n');
        expect(plan).toContain('items_ts');
        // The scan's order comes from the index (no sort of everything since the bound), and each update's asked
        // lookup is on items_session_ts.
        expect(plan).not.toMatch(/TEMP B-TREE/);
        expect(plan).toContain('items_session_ts');
      } finally {
        cleanup();
      }
    });

    test('lastAgentSinceUser: the newest agent item after the newest user item, or null', () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.addItems([item('A', 'api-7a', 'agent', 1), item('U', 'api-7a', 'user', 2), item('B', 'api-7a', 'agent', 3), item('C', 'api-7a', 'agent', 4)]);
        expect(repo.lastAgentSinceUser('api-7a')?.id).toBe('C');
        repo.addItems([item('A', 'docs-91', 'agent', 1), item('U', 'docs-91', 'user', 2)].map((i) => ({ ...i, id: `d-${i.id}` })));
        expect(repo.lastAgentSinceUser('docs-91')).toBeNull();
      } finally {
        cleanup();
      }
    });

    test('latestActivity: the newest agent or tools item, never a receipt', () => {
      const { repo, cleanup } = tempDb();
      try {
        repo.addItems([item('a', 'api-7a', 'agent', 1), item('t', 'api-7a', 'tools', 2), item('r', 'api-7a', 'receipt', 3), item('u', 'api-7a', 'user', 4)]);
        expect(repo.latestActivity('api-7a')?.id).toBe('t');
        expect(repo.latestActivity('none')).toBeNull();
      } finally {
        cleanup();
      }
    });
  });

  describe('search index and helpers (search T2)', () => {
    const session = (id: string, machine = 'local', extra: Partial<Session> = {}): Session => ({
      id, machine, name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`,
      pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1_000, ...extra
    });
    const item = (id: string, sessionId: string, kind: ThreadItem['kind'], ts: number, text = id): ThreadItem => ({ id, sessionId, kind, ts, text });
    const fts = (db: DatabaseSync, match: string) =>
      (db.prepare('SELECT rowid FROM items_fts WHERE items_fts MATCH ?').all(match) as { rowid: number }[]).length;

    test('addItems indexes agent and user items only, and a duplicate addItems adds nothing to the index', () => {
      const db = openDb(':memory:');
      const repo = new Repo(db);
      repo.addItems([item('a', 'api-7a', 'agent', 1, 'deploy finished'), item('u', 'api-7a', 'user', 2, 'deploy again'),
        item('t', 'api-7a', 'tools', 3, 'Ran 1 tool: deploy'), item('g', 'api-7a', 'gap', 4, 'deploy gap')]);
      expect(fts(db, 'deploy')).toBe(2);
      expect(repo.addItems([item('a', 'api-7a', 'agent', 1, 'deploy finished')])).toBe(0);
      expect(fts(db, 'deploy')).toBe(2);
      expect(fts(db, 'finished')).toBe(1);
      db.close();
    });

    test('pruneInactive removes the pruned rows from the index, and keeps the rest', () => {
      const db = openDb(':memory:');
      const repo = new Repo(db);
      repo.upsertSession(session('old-3d', 'local', { lastActivity: 100 }));
      repo.upsertSession(session('api-7a', 'local', { lastActivity: 9_000 }));
      repo.addItems([item('o1', 'old-3d', 'agent', 50, 'stale cache note'), item('o2', 'old-3d', 'user', 60, 'cache please'),
        item('k1', 'api-7a', 'agent', 8_000, 'fresh cache note')]);
      expect(fts(db, 'cache')).toBe(3);
      repo.pruneInactive(1_000);
      expect(fts(db, 'cache')).toBe(1);
      expect(fts(db, 'stale')).toBe(0);
      expect(fts(db, 'fresh')).toBe(1);
      db.close();
    });

    test('existingIds: the given ids that are stored, in one query', () => {
      const repo = new Repo(openDb(':memory:'));
      repo.addItems([item('a', 'api-7a', 'agent', 1), item('b', 'api-7a', 'user', 2)]);
      expect(repo.existingIds(['a', 'x', 'b', 'a'])).toEqual(new Set(['a', 'b']));
      expect(repo.existingIds([])).toEqual(new Set());
      expect(repo.existingIds(["it's", '"q"'])).toEqual(new Set());
    });

    test('lastItemTs: the newest item of any session on the machine, or null', () => {
      const repo = new Repo(openDb(':memory:'));
      repo.upsertSession(session('api-7a', 'local'));
      repo.upsertSession(session('docs-91', 'build-box'));
      repo.upsertSession(session('eval-12', 'build-box'));
      repo.upsertSession(session('web-b8', 'gpu-box'));
      repo.addItems([item('a', 'api-7a', 'agent', 900), item('d1', 'docs-91', 'agent', 300), item('d2', 'docs-91', 'tools', 450),
        item('e1', 'eval-12', 'user', 400)]);
      expect(repo.lastItemTs('local')).toBe(900);
      expect(repo.lastItemTs('build-box')).toBe(450);
      expect(repo.lastItemTs('gpu-box')).toBeNull();
      expect(repo.lastItemTs('nowhere')).toBeNull();
    });

    test('around: the item with the one before and the one after it, by (ts, rowid)', () => {
      const repo = new Repo(openDb(':memory:'));
      // Equal timestamps keep insertion order; another session's items never come in.
      repo.addItems([item('a', 's', 'user', 10), item('b', 's', 'agent', 20), item('c', 's', 'agent', 20), item('d', 's', 'tools', 30),
        item('x', 'other', 'agent', 20)]);
      const ids = (sessionId: string, itemId: string) => repo.around(sessionId, itemId).map((i) => i.id);
      expect(ids('s', 'b')).toEqual(['a', 'b', 'c']);
      expect(ids('s', 'c')).toEqual(['b', 'c', 'd']);
      expect(ids('s', 'a')).toEqual(['a', 'b']);
      expect(ids('s', 'd')).toEqual(['c', 'd']);
      expect(ids('s', 'gone')).toEqual([]);
      expect(ids('other', 'b')).toEqual([]);
      expect(repo.around('s', 'b')[1]).toMatchObject(item('b', 's', 'agent', 20));
    });
  });

  // Ask for status (spec 5.3): at start, each session's newest update with its question, and the items after it.
  test('lastUpdates: the newest update per session, the user item before it, and the agent, user and tools items after it, in one query', () => {
    const db = openDb(':memory:'), repo = new Repo(db);
    const it = (id: string, sessionId: string, kind: ThreadItem['kind'], ts: number, mark?: ThreadItem['mark']): ThreadItem => ({ id, sessionId, kind, ts, text: `t-${id}`, ...(mark && { mark }) });
    repo.addItems([
      it('q1', 'a', 'user', 10, 'status'), it('u1', 'a', 'agent', 11, 'update'),
      it('q2', 'a', 'user', 20, 'status'), it('x2', 'a', 'agent', 20), it('u2', 'a', 'agent', 21, 'update'),
      it('n1', 'a', 'agent', 21), it('n2', 'a', 'tools', 30), it('n3', 'a', 'user', 31), it('r', 'a', 'receipt', 32), it('g', 'a', 'gap', 33), it('e', 'a', 'agent', 34, 'turn-end'),
      it('u3', 'b', 'agent', 5, 'update'),
      it('z', 'c', 'agent', 50)
    ]);
    let queries = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => (queries++, prepare(sql))) as typeof db.prepare;
    const lasts = repo.lastUpdates();
    expect(queries).toBe(1);
    expect(lasts.sort((x, y) => x.sessionId.localeCompare(y.sessionId))).toEqual([
      { sessionId: 'a', update: { itemId: 'u2', ts: 21, text: 't-u2', asked: { itemId: 'q2', ts: 20, text: 't-q2' } }, since: 4 },
      { sessionId: 'b', update: { itemId: 'u3', ts: 5, text: 't-u3' }, since: 0 }
    ]);
  });
});

describe('Repo: session status', () => {
  test('a row stored as "waiting" (0.95.0 kept the poll\'s word) reads as idle; busy and ended read as stored', () => {
    const db = openDb(':memory:');
    const repo = new Repo(db);
    const s = (id: string): Session => ({ id, machine: 'local', name: id, cwd: '/tmp', transcriptPath: '', pid: null, status: 'busy', target: { kind: 'none' }, muted: false, lastActivity: 1_000 });
    for (const id of ['w', 'b', 'e']) repo.upsertSession(s(id));
    db.prepare("UPDATE sessions SET status = 'waiting' WHERE id = 'w'").run();
    db.prepare("UPDATE sessions SET status = 'ended' WHERE id = 'e'").run();
    expect(Object.fromEntries(repo.listSessions().map((x) => [x.id, x.status]))).toEqual({ w: 'idle', b: 'busy', e: 'ended' });
    db.close();
  });
});
