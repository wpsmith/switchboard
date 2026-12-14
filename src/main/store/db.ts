import { DatabaseSync } from 'node:sqlite';

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync) {
  const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
  const current = version.user_version;

  if (current < 1) {
    db.exec(`
      CREATE TABLE machines (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        state TEXT NOT NULL,
        since INTEGER NOT NULL,
        enabled INTEGER NOT NULL
      );

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        machine TEXT NOT NULL,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        transcript_path TEXT NOT NULL,
        pid INTEGER,
        status TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_machine TEXT,
        target_pane TEXT,
        target_label TEXT,
        muted INTEGER NOT NULL,
        last_activity INTEGER NOT NULL
      );

      CREATE TABLE items (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        ts INTEGER NOT NULL,
        text TEXT NOT NULL,
        source TEXT,
        ask_id TEXT,
        review_id TEXT
      );
      CREATE INDEX items_session_ts ON items(session_id, ts);

      CREATE TABLE asks (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        machine TEXT NOT NULL,
        kind TEXT NOT NULL,
        item_id TEXT,
        question TEXT NOT NULL,
        context TEXT NOT NULL,
        options TEXT NOT NULL,
        blocked INTEGER NOT NULL,
        since INTEGER NOT NULL,
        state TEXT NOT NULL,
        answer_item_id TEXT
      );

      CREATE TABLE todos (
        item_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        done INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE saved_answers (
        id TEXT PRIMARY KEY,
        ask_id TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        session_name TEXT NOT NULL,
        saved_at INTEGER NOT NULL
      );
      CREATE INDEX saved_answers_search ON saved_answers(question, answer, session_name);

      CREATE TABLE reviews (
        id TEXT PRIMARY KEY,
        machine TEXT NOT NULL,
        file TEXT NOT NULL,
        url TEXT NOT NULL,
        status TEXT NOT NULL,
        pending_notes INTEGER NOT NULL,
        listening INTEGER NOT NULL,
        session_id TEXT,
        last_session_uuid TEXT
      );

      CREATE TABLE offsets (
        path TEXT NOT NULL,
        machine TEXT NOT NULL,
        offset INTEGER NOT NULL,
        PRIMARY KEY (path, machine)
      );

      CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data TEXT NOT NULL
      );

      PRAGMA user_version = 1;
    `);
  }

  if (current < 2) {
    db.exec(`
      ALTER TABLE asks ADD COLUMN closed_at INTEGER;
      PRAGMA user_version = 2;
    `);
  }

  if (current < 3) {
    db.exec(`
      ALTER TABLE reviews ADD COLUMN title TEXT NOT NULL DEFAULT '';
      ALTER TABLE reviews ADD COLUMN last_session_cwd TEXT;
      PRAGMA user_version = 3;
    `);
  }

  if (current < 4) {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN trashed_at INTEGER;
      PRAGMA user_version = 4;
    `);
  }

  if (current < 5) {
    // One transaction: a step that fails halfway would leave mark added at version 4, and every later start would
    // fail on "duplicate column".
    db.exec('BEGIN');
    try {
      db.exec(`
        ALTER TABLE items ADD COLUMN mark TEXT;
        ALTER TABLE sessions ADD COLUMN seen_at INTEGER NOT NULL DEFAULT 0;
        UPDATE sessions SET seen_at = last_activity;
        CREATE INDEX items_ts ON items(ts);
        PRAGMA user_version = 5;
      `);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  if (current < 6) {
    // Search (search spec 5.9): a full-text index of the agent and user items, kept by triggers. Item text is never
    // updated (addItems is ON CONFLICT DO NOTHING), so there is no update trigger. One transaction, like step 5.
    // The index keys on items.rowid, which VACUUM may renumber. Anything that ever runs VACUUM must refill items_fts
    // afterwards: INSERT INTO items_fts(items_fts) VALUES ('delete-all'), then the INSERT ... SELECT below.
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE VIRTUAL TABLE items_fts USING fts5(text, content='items', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
        CREATE VIRTUAL TABLE items_vocab USING fts5vocab(items_fts, 'row');
        CREATE TRIGGER items_fts_ai AFTER INSERT ON items WHEN new.kind IN ('agent', 'user')
          BEGIN INSERT INTO items_fts(rowid, text) VALUES (new.rowid, new.text); END;
        CREATE TRIGGER items_fts_ad AFTER DELETE ON items WHEN old.kind IN ('agent', 'user')
          BEGIN INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
        INSERT INTO items_fts(rowid, text) SELECT rowid, text FROM items WHERE kind IN ('agent', 'user');
        PRAGMA user_version = 6;
      `);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  if (current < 7) {
    // Thread images: a user item's image references as JSON (ThreadImage[]), never their data.
    db.exec(`
      ALTER TABLE items ADD COLUMN images TEXT;
      PRAGMA user_version = 7;
    `);
  }

  if (current < 8) {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN archived_at INTEGER;
      PRAGMA user_version = 8;
    `);
  }

  if (current < 9) {
    // Points and levels: daily tallies, session activity, badges earned. Never pruned. One transaction, like step 5:
    // a crash between the CREATEs would leave points_days at version 8, and every later start would fail on it.
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE points_days (
          day TEXT PRIMARY KEY,
          responses INTEGER NOT NULL,
          quick INTEGER NOT NULL,
          raised INTEGER NOT NULL,
          longest_wait_ms INTEGER NOT NULL
        );
        CREATE TABLE points_sessions (
          session_id TEXT PRIMARY KEY,
          responses INTEGER NOT NULL,
          quick INTEGER NOT NULL,
          turns INTEGER NOT NULL
        );
        CREATE TABLE badges (
          id TEXT NOT NULL,
          scope TEXT NOT NULL,
          earned_at INTEGER NOT NULL,
          PRIMARY KEY (id, scope)
        );
        PRAGMA user_version = 9;
      `);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}
