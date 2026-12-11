import type { DatabaseSync } from 'node:sqlite';
import type {
  Machine,
  Session,
  ThreadItem,
  Ask,
  Todo,
  SavedAnswer,
  Review,
  Settings,
  DeepPartial,
  MachineId,
  FeedEntry,
  ThreadImage
} from '../../shared/types';
import { THREAD_PAGE } from '../../shared/ipc';
import type { StatusUpdateRef } from '../../shared/status';

// A type, not an interface: node:sqlite rows are Records, and only a type literal converts from one.
type AskRow = {
  id: string;
  session_id: string | null;
  machine: string;
  kind: string;
  item_id: string | null;
  question: string;
  context: string;
  options: string;
  blocked: number;
  since: number;
  state: string;
  answer_item_id: string | null;
  closed_at: number | null;
};

const toAsk = (r: AskRow): Ask => ({
  id: r.id,
  sessionId: r.session_id,
  machine: r.machine,
  kind: r.kind as Ask['kind'],
  itemId: r.item_id,
  question: r.question,
  context: r.context,
  options: JSON.parse(r.options),
  blocked: r.blocked === 1,
  since: r.since,
  state: r.state as Ask['state'],
  answerItemId: r.answer_item_id,
  closedAt: r.closed_at
});

type ItemRow = {
  id: string;
  session_id: string;
  kind: string;
  ts: number;
  text: string;
  source: string | null;
  ask_id: string | null;
  review_id: string | null;
  mark: string | null;
  images: string | null;
};

const toItem = (r: ItemRow): ThreadItem => ({
  id: r.id,
  sessionId: r.session_id,
  kind: r.kind as ThreadItem['kind'],
  ts: r.ts,
  text: r.text,
  source: r.source as 'app' | 'terminal' | undefined,
  askId: r.ask_id ?? undefined,
  reviewId: r.review_id ?? undefined,
  mark: (r.mark ?? undefined) as ThreadItem['mark'],
  ...(r.images && { images: JSON.parse(r.images) })
});

/** getFeed's cap (home feed spec 5.8). */
export const FEED_MAX = 500;

/** The home feed's one scan, on the items_ts index: (since, limit). Exported for its EXPLAIN QUERY PLAN test. */
export const FEED_SQL = `SELECT i.*, CASE WHEN i.mark = 'update' THEN
    (SELECT u.id FROM items u WHERE u.session_id = i.session_id AND u.kind = 'user' AND u.ts <= i.ts
     ORDER BY u.ts DESC, u.rowid DESC LIMIT 1) END AS asked_id
  FROM items i
  WHERE i.ts >= ? AND (i.mark IS NOT NULL OR i.kind IN ('receipt', 'gap'))
  AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = i.session_id AND s.trashed_at IS NOT NULL)
  ORDER BY i.ts DESC, i.rowid DESC LIMIT ?`;

export class Repo {
  /** The store's database, for the search index's own queries (search/messages.ts). */
  readonly db: DatabaseSync;

  /**
   * Set by Core to count the Café's points on an ask's transitions (spec 5.16, R26): the single write path for asks.
   * Called after each write with the row as it was before (null for a new ask), so the caller sees open→closed and inserts.
   */
  onAskWrite?: (next: Ask, prev: Ask | null) => void;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  upsertMachine(m: Machine): void {
    this.db
      .prepare(
        `INSERT INTO machines (id, label, state, since, enabled)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           label = excluded.label,
           state = excluded.state,
           since = excluded.since,
           enabled = excluded.enabled`
      )
      .run(m.id, m.label, m.state, m.since, m.enabled ? 1 : 0);
  }

  upsertSession(s: Session): void {
    // node:sqlite can't bind undefined (issue #1): a missing pid is none; a missing required field is a bug, named here.
    for (const k of ['id', 'machine', 'name', 'cwd', 'transcriptPath', 'status', 'lastActivity'] as const)
      if (s[k] === undefined) throw new Error(`upsertSession ${s.id}: ${k} is undefined`);
    this.db
      .prepare(
        `INSERT INTO sessions (id, machine, name, cwd, transcript_path, pid, status,
                               target_kind, target_machine, target_pane, target_label,
                               muted, last_activity, trashed_at, seen_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           machine = excluded.machine,
           name = excluded.name,
           cwd = excluded.cwd,
           transcript_path = excluded.transcript_path,
           pid = excluded.pid,
           status = excluded.status,
           target_kind = excluded.target_kind,
           target_machine = excluded.target_machine,
           target_pane = excluded.target_pane,
           target_label = excluded.target_label,
           muted = excluded.muted,
           last_activity = excluded.last_activity,
           trashed_at = excluded.trashed_at,
           seen_at = excluded.seen_at,
           archived_at = excluded.archived_at`
      )
      .run(
        s.id,
        s.machine,
        s.name,
        s.cwd,
        s.transcriptPath,
        s.pid ?? null,
        s.status,
        s.target.kind,
        s.target.kind !== 'none' ? s.target.machine : null,
        s.target.kind !== 'none' ? s.target.pane : null,
        s.target.kind !== 'none' ? s.target.label : null,
        s.muted ? 1 : 0,
        s.lastActivity,
        s.trashedAt ?? null,
        s.seenAt ?? s.lastActivity,
        s.archivedAt ?? null
      );
  }

  listSessions(): Session[] {
    const rows = this.db.prepare('SELECT * FROM sessions').all() as Array<{
      id: string;
      machine: string;
      name: string;
      cwd: string;
      transcript_path: string;
      pid: number | null;
      status: string;
      target_kind: string;
      target_machine: string | null;
      target_pane: string | null;
      target_label: string | null;
      muted: number;
      last_activity: number;
      trashed_at: number | null;
      seen_at: number;
      archived_at: number | null;
    }>;

    return rows.map(r => ({
      id: r.id,
      machine: r.machine,
      name: r.name,
      cwd: r.cwd,
      transcriptPath: r.transcript_path,
      pid: r.pid,
      // A row stored before "waiting" was mapped (0.95.0 and earlier) reads as idle.
      status: r.status === 'busy' || r.status === 'ended' ? r.status : 'idle',
      target:
        r.target_kind === 'none'
          ? { kind: 'none' }
          : {
              kind: r.target_kind as 'tmux' | 'herdr',
              machine: r.target_machine!,
              pane: r.target_pane!,
              label: r.target_label!
            },
      muted: r.muted === 1,
      lastActivity: r.last_activity,
      trashedAt: r.trashed_at,
      archivedAt: r.archived_at,
      seenAt: r.seen_at
    }));
  }

  addItems(items: ThreadItem[]): number {
    const stmt = this.db.prepare(
      `INSERT INTO items (id, session_id, kind, ts, text, source, ask_id, review_id, mark, images)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`
    );

    let inserted = 0;
    for (const item of items) {
      const result = stmt.run(
        item.id,
        item.sessionId,
        item.kind,
        item.ts,
        item.text,
        item.source ?? null,
        item.askId ?? null,
        item.reviewId ?? null,
        item.mark ?? null,
        item.images?.length ? JSON.stringify(item.images) : null
      );
      if (result.changes > 0) inserted++;
    }
    return inserted;
  }

  item(id: string): ThreadItem | null {
    return this.items('SELECT * FROM items WHERE id = ?', id)[0] ?? null;
  }

  /**
   * The newest `limit` items of a session (older than item `beforeId`, if given), oldest first.
   * Equal timestamps keep insertion order (rowid), so paging by item never skips or repeats one.
   */
  thread(sessionId: string, limit = THREAD_PAGE, beforeId?: string): ThreadItem[] {
    const older = beforeId === undefined ? '' : 'AND (ts, rowid) < (SELECT ts, rowid FROM items WHERE id = ?)';
    const params = beforeId === undefined ? [sessionId, limit] : [sessionId, beforeId, limit];
    return this.items(
      `SELECT * FROM (SELECT *, rowid AS r FROM items WHERE session_id = ? ${older} ORDER BY ts DESC, rowid DESC LIMIT ?) ORDER BY ts ASC, r ASC`,
      ...params
    );
  }

  /** How many user and agent messages a session has. */
  messageCount(sessionId: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM items WHERE session_id = ? AND kind IN ('user', 'agent')").get(sessionId) as { n: number }).n;
  }

  setMark(itemId: string, mark: ThreadItem['mark'] | null): void {
    this.db.prepare('UPDATE items SET mark = ? WHERE id = ?').run(mark ?? null, itemId);
  }

  /**
   * The home feed since `since`: marked items, receipts and gaps of sessions not trashed, newest first. An update's
   * `asked` is its session's newest user item at or before it.
   */
  feed(since: number, limit = FEED_MAX): FeedEntry[] {
    // Two queries whatever the count: the feed (each update's asked id found on items_session_ts), then those asks.
    const rows = this.db.prepare(FEED_SQL).all(since, limit) as Array<ItemRow & { asked_id: string | null }>;
    const askedIds = rows.flatMap((r) => (r.asked_id ? [r.asked_id] : []));
    const asked = new Map(
      this.items('SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(askedIds)).map((i) => [i.id, i])
    );
    return rows.map((r) => {
      const item = toItem(r), a = r.asked_id ? asked.get(r.asked_id) : undefined;
      return a ? { item, asked: a } : { item };
    });
  }

  /** The newest agent item after the session's newest user item (any, if it has none). */
  lastAgentSinceUser(sessionId: string): ThreadItem | null {
    return this.items(
      `SELECT * FROM items WHERE session_id = ? AND kind = 'agent'
       AND ts > COALESCE((SELECT MAX(ts) FROM items WHERE session_id = ? AND kind = 'user'), -1)
       ORDER BY ts DESC, rowid DESC LIMIT 1`,
      sessionId, sessionId
    )[0] ?? null;
  }

  /**
   * Each session's newest `update` item (ask-for-status spec 5.3), with the user item before it as FEED_SQL pairs them,
   * and how many agent, user and tools items came after it: one query, at start.
   */
  // ponytail: no index on mark, so this scans items once per launch; add items(mark) if launches get slow.
  lastUpdates(): { sessionId: string; update: StatusUpdateRef; since: number }[] {
    const rows = this.db.prepare(
      `WITH last AS (
         SELECT i.id, i.session_id, i.ts, i.text, i.rowid AS r FROM items i WHERE i.mark = 'update'
         AND NOT EXISTS (SELECT 1 FROM items j WHERE j.session_id = i.session_id AND j.mark = 'update' AND (j.ts, j.rowid) > (i.ts, i.rowid))
       )
       SELECT l.id, l.session_id, l.ts, l.text, a.id AS a_id, a.ts AS a_ts, a.text AS a_text,
         (SELECT COUNT(*) FROM items x WHERE x.session_id = l.session_id AND x.kind IN ('agent', 'user', 'tools') AND (x.ts, x.rowid) > (l.ts, l.r)) AS since
       FROM last l LEFT JOIN items a ON a.id = (SELECT u.id FROM items u WHERE u.session_id = l.session_id AND u.kind = 'user' AND u.ts <= l.ts
         ORDER BY u.ts DESC, u.rowid DESC LIMIT 1)`
    ).all() as { id: string; session_id: string; ts: number; text: string; a_id: string | null; a_ts: number | null; a_text: string | null; since: number }[];
    return rows.map((r) => ({
      sessionId: r.session_id,
      update: { itemId: r.id, ts: r.ts, text: r.text, ...(r.a_id !== null && { asked: { itemId: r.a_id, ts: r.a_ts!, text: r.a_text! } }) },
      since: r.since
    }));
  }

  /** The newest agent or tools item: what the session is doing. */
  latestActivity(sessionId: string): ThreadItem | null {
    return this.items(
      `SELECT * FROM items WHERE session_id = ? AND kind IN ('agent', 'tools') ORDER BY ts DESC, rowid DESC LIMIT 1`,
      sessionId
    )[0] ?? null;
  }

  /** Agent items newer than `since`, at least `minChars` long, that no ask came from; newest first. */
  unaskedAgentItems(since: number, minChars: number, limit: number): ThreadItem[] {
    return this.items(
      `SELECT * FROM items i WHERE kind = 'agent' AND ts > ? AND length(text) >= ?
       AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.item_id = i.id) ORDER BY ts DESC LIMIT ?`,
      since, minChars, limit
    );
  }

  /** The first user item typed in the terminal in a session at or after `ts`, if any. */
  firstTerminalReply(sessionId: string, ts: number): ThreadItem | null {
    return this.items(
      `SELECT * FROM items WHERE session_id = ? AND kind = 'user' AND source = 'terminal' AND ts >= ? ORDER BY ts ASC LIMIT 1`,
      sessionId, ts
    )[0] ?? null;
  }

  /** Which of `ids` are stored items, in one query (search deduplicates transcript lines against them, spec 5.3). */
  existingIds(ids: string[]): Set<string> {
    if (!ids.length) return new Set();
    const rows = this.db.prepare('SELECT id FROM items WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids)) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  }

  /** The newest item's ts over the machine's sessions, or null: how far an offline machine's stored messages go. */
  lastItemTs(machine: MachineId): number | null {
    // One max per session on items_session_ts, not a scan of the machine's items.
    const row = this.db
      .prepare('SELECT MAX((SELECT MAX(ts) FROM items WHERE session_id = s.id)) AS ts FROM sessions s WHERE s.machine = ?')
      .get(machine) as { ts: number | null };
    return row.ts;
  }

  /** The item, with the session's item before and after it by (ts, rowid), oldest first; [] if it isn't the session's. */
  around(sessionId: string, itemId: string): ThreadItem[] {
    return this.items(
      `WITH t AS (SELECT ts, rowid AS r FROM items WHERE id = ? AND session_id = ?)
       SELECT * FROM (SELECT i.*, i.rowid AS r FROM items i, t WHERE i.session_id = ? AND (i.ts, i.rowid) < (t.ts, t.r)
                      ORDER BY i.ts DESC, i.rowid DESC LIMIT 1)
       UNION ALL SELECT i.*, i.rowid AS r FROM items i, t WHERE i.rowid = t.r
       UNION ALL SELECT * FROM (SELECT i.*, i.rowid AS r FROM items i, t WHERE i.session_id = ? AND (i.ts, i.rowid) > (t.ts, t.r)
                                ORDER BY i.ts ASC, i.rowid ASC LIMIT 1)
       ORDER BY ts ASC, r ASC`,
      itemId, sessionId, sessionId, sessionId
    );
  }

  private items(sql: string, ...params: (string | number)[]): ThreadItem[] {
    return (this.db.prepare(sql).all(...params) as ItemRow[]).map(toItem);
  }

  upsertAsk(a: Ask): void {
    const prev = this.onAskWrite ? this.ask(a.id) : null; // read before the write: the caller needs the transition
    this.db
      .prepare(
        `INSERT INTO asks (id, session_id, machine, kind, item_id, question, context,
                           options, blocked, since, state, answer_item_id, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           session_id = excluded.session_id,
           machine = excluded.machine,
           kind = excluded.kind,
           item_id = excluded.item_id,
           question = excluded.question,
           context = excluded.context,
           options = excluded.options,
           blocked = excluded.blocked,
           since = excluded.since,
           state = excluded.state,
           answer_item_id = excluded.answer_item_id,
           closed_at = excluded.closed_at`
      )
      .run(
        a.id,
        a.sessionId,
        a.machine,
        a.kind,
        a.itemId,
        a.question,
        a.context,
        JSON.stringify(a.options),
        a.blocked ? 1 : 0,
        a.since,
        a.state,
        a.answerItemId,
        a.closedAt
      );
    this.onAskWrite?.(a, prev);
  }

  /** Open asks in raise order: by since, then the order they were stored (ties are same-millisecond lines). */
  openAsks(): Ask[] {
    return (this.db.prepare("SELECT * FROM asks WHERE state = 'open' ORDER BY since, rowid").all() as AskRow[]).map(toAsk);
  }

  /** Every stored ask, closed ones too (the thread tags them); retention prunes the closed ones. */
  asks(): Ask[] {
    return (this.db.prepare('SELECT * FROM asks ORDER BY since, rowid').all() as AskRow[]).map(toAsk);
  }

  ask(id: string): Ask | null {
    const row = this.db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as AskRow | undefined;
    return row ? toAsk(row) : null;
  }

  /**
   * Deletes the thread items and closed asks of sessions last active before `before` (retention, spec 6.6).
   * Open asks, to-dos (and the items they point at) and saved answers stay. Returns the rows removed.
   */
  pruneInactive(before: number): number {
    const stale = 'SELECT id FROM sessions WHERE last_activity < ?';
    const items = this.db.prepare(`DELETE FROM items WHERE session_id IN (${stale}) AND id NOT IN (SELECT item_id FROM todos)`).run(before);
    const asks = this.db.prepare(`DELETE FROM asks WHERE state != 'open' AND session_id IN (${stale})`).run(before);
    return Number(items.changes) + Number(asks.changes);
  }

  /** Replaces an item's image references (thread images: a later "[Image: source:]" line names their files). */
  setImages(id: string, images: ThreadImage[]): void {
    this.db.prepare('UPDATE items SET images = ? WHERE id = ?').run(images.length ? JSON.stringify(images) : null, id);
  }

  /** The hashes of every stored item's images: the image cache keeps these (thread images). */
  imageShas(): Set<string> {
    const rows = this.db
      .prepare(`SELECT DISTINCT json_extract(j.value, '$.sha') AS sha FROM items i, json_each(i.images) j WHERE i.images IS NOT NULL`)
      .all() as { sha: string | null }[];
    return new Set(rows.flatMap((r) => (r.sha ? [r.sha] : [])));
  }

  /** Runs `f` as one transaction: one disk sync, not one per row. Nothing else may write until it settles. */
  async batch<T>(f: () => Promise<T>): Promise<T> {
    this.db.exec('BEGIN');
    try {
      const r = await f();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  setOffset(path: string, machine: MachineId, offset: number): void {
    this.db
      .prepare(
        `INSERT INTO offsets (path, machine, offset)
         VALUES (?, ?, ?)
         ON CONFLICT (path, machine) DO UPDATE SET offset = excluded.offset`
      )
      .run(path, machine, offset);
  }

  offset(path: string, machine: MachineId): number {
    const row = this.db
      .prepare('SELECT offset FROM offsets WHERE path = ? AND machine = ?')
      .get(path, machine) as { offset: number } | undefined;
    return row?.offset ?? 0;
  }

  toggleTodo(itemId: string, sessionId: string, now: number): void {
    const existing = this.db
      .prepare('SELECT item_id FROM todos WHERE item_id = ?')
      .get(itemId) as { item_id: string } | undefined;

    if (existing) {
      this.db.prepare('DELETE FROM todos WHERE item_id = ?').run(itemId);
    } else {
      this.db
        .prepare('INSERT INTO todos (item_id, session_id, done, created_at) VALUES (?, ?, ?, ?)')
        .run(itemId, sessionId, 0, now);
    }
  }

  setTodoDone(itemId: string, done: boolean): void {
    this.db.prepare('UPDATE todos SET done = ? WHERE item_id = ?').run(done ? 1 : 0, itemId);
  }

  todos(): Todo[] {
    const rows = this.db
      .prepare('SELECT t.*, i.text FROM todos t LEFT JOIN items i ON i.id = t.item_id ORDER BY t.created_at')
      .all() as Array<{
      item_id: string;
      session_id: string;
      done: number;
      created_at: number;
      text: string | null;
    }>;

    return rows.map(r => ({
      itemId: r.item_id,
      sessionId: r.session_id,
      done: r.done === 1,
      createdAt: r.created_at,
      text: r.text ?? ''
    }));
  }

  saveAnswer(sa: SavedAnswer): void {
    this.db
      .prepare(
        `INSERT INTO saved_answers (id, ask_id, question, answer, session_name, saved_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           ask_id = excluded.ask_id,
           question = excluded.question,
           answer = excluded.answer,
           session_name = excluded.session_name,
           saved_at = excluded.saved_at`
      )
      .run(sa.id, sa.askId, sa.question, sa.answer, sa.sessionName, sa.savedAt);
  }

  searchSaved(q: string): SavedAnswer[] {
    const pattern = `%${q.toLowerCase()}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM saved_answers
         WHERE LOWER(question) LIKE ? OR LOWER(answer) LIKE ? OR LOWER(session_name) LIKE ?`
      )
      .all(pattern, pattern, pattern) as Array<{
      id: string;
      ask_id: string;
      question: string;
      answer: string;
      session_name: string;
      saved_at: number;
    }>;

    return rows.map(r => ({
      id: r.id,
      askId: r.ask_id,
      question: r.question,
      answer: r.answer,
      sessionName: r.session_name,
      savedAt: r.saved_at
    }));
  }

  upsertReview(r: Review): void {
    this.db
      .prepare(
        `INSERT INTO reviews (id, machine, file, url, status, pending_notes, listening,
                              session_id, last_session_uuid, title, last_session_cwd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           machine = excluded.machine,
           file = excluded.file,
           url = excluded.url,
           status = excluded.status,
           pending_notes = excluded.pending_notes,
           listening = excluded.listening,
           session_id = excluded.session_id,
           last_session_uuid = excluded.last_session_uuid,
           title = excluded.title,
           last_session_cwd = excluded.last_session_cwd`
      )
      .run(
        r.id,
        r.machine,
        r.file,
        r.url,
        r.status,
        r.pendingNotes,
        r.listening ? 1 : 0,
        r.sessionId,
        r.lastSessionUuid,
        r.title,
        r.lastSessionCwd
      );
  }

  deleteReview(id: string): void {
    this.db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  }

  reviews(): Review[] {
    const rows = this.db.prepare('SELECT * FROM reviews').all() as Array<{
      id: string;
      machine: string;
      file: string;
      url: string;
      status: string;
      pending_notes: number;
      listening: number;
      session_id: string | null;
      last_session_uuid: string | null;
      title: string;
      last_session_cwd: string | null;
    }>;

    return rows.map(r => ({
      id: r.id,
      machine: r.machine,
      file: r.file,
      url: r.url,
      status: r.status,
      pendingNotes: r.pending_notes,
      listening: r.listening === 1,
      sessionId: r.session_id,
      lastSessionUuid: r.last_session_uuid,
      title: r.title,
      lastSessionCwd: r.last_session_cwd
    }));
  }

  /** The settings row as stored: app state, plus the preferences of builds before settings.json (spec 5.4). */
  settingsBlob(): Record<string, unknown> | undefined {
    const row = this.db.prepare('SELECT data FROM settings WHERE id = 1').get() as { data: string } | undefined;
    return row && JSON.parse(row.data);
  }

  setSettingsBlob(data: Record<string, unknown>): void {
    this.db
      .prepare(
        `INSERT INTO settings (id, data)
         VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data`
      )
      .run(JSON.stringify(data));
  }

  /** App state only; preferences are in settings.json (config/settings-store.ts). */
  settings(): AppState {
    return appState(this.settingsBlob() ?? {});
  }

  /** Merges the app state in `patch` into the row; anything else in it is ignored. */
  updateSettings(patch: DeepPartial<Settings> & { preferencesMoved?: true }): void {
    this.setSettingsBlob(deepMerge(this.settingsBlob() ?? {}, appState(patch)));
  }
}

/** What the database keeps of Settings (spec 5.4): first-run and setup flags, never preferences. */
// A type, not an interface, so it fits the row's Record type.
export type AppState = {
  hooksOffered?: boolean;
  setupOffered?: boolean;
  imported?: boolean;
  classifier?: { setupDismissed?: boolean };
  /** Set once the preferences in this row were moved to settings.json. */
  preferencesMoved?: true;
  homeSeenAt?: number;
};

/** The app state in `o`, leaving out what isn't set. */
export function appState(o: DeepPartial<Settings> & { preferencesMoved?: true }): AppState {
  const { hooksOffered, setupOffered, imported, preferencesMoved, homeSeenAt } = o;
  const setupDismissed = o.classifier?.setupDismissed;
  return {
    ...(hooksOffered !== undefined && { hooksOffered }),
    ...(setupOffered !== undefined && { setupOffered }),
    ...(imported !== undefined && { imported }),
    ...(homeSeenAt !== undefined && { homeSeenAt }),
    ...(setupDismissed !== undefined && { classifier: { setupDismissed } }),
    ...(preferencesMoved && { preferencesMoved })
  };
}

export function deepMerge<T>(target: T, source: DeepPartial<T>): T {
  const result: any = { ...target };
  for (const key in source) {
    const sourceValue = source[key];
    const targetValue = result[key];
    if (
      sourceValue &&
      typeof sourceValue === 'object' &&
      !Array.isArray(sourceValue) &&
      targetValue &&
      typeof targetValue === 'object' &&
      !Array.isArray(targetValue)
    ) {
      result[key] = deepMerge(targetValue, sourceValue);
    } else if (sourceValue !== undefined) {
      result[key] = sourceValue;
    }
  }
  return result;
}
