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
  MachineId
} from '../../shared/types';
import { DEFAULT_SETTINGS } from '../../shared/defaults';

export class Repo {
  private db: DatabaseSync;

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
    this.db
      .prepare(
        `INSERT INTO sessions (id, machine, name, cwd, transcript_path, pid, status,
                               target_kind, target_machine, target_pane, target_label,
                               muted, last_activity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
           last_activity = excluded.last_activity`
      )
      .run(
        s.id,
        s.machine,
        s.name,
        s.cwd,
        s.transcriptPath,
        s.pid,
        s.status,
        s.target.kind,
        s.target.kind !== 'none' ? s.target.machine : null,
        s.target.kind !== 'none' ? s.target.pane : null,
        s.target.kind !== 'none' ? s.target.label : null,
        s.muted ? 1 : 0,
        s.lastActivity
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
    }>;

    return rows.map(r => ({
      id: r.id,
      machine: r.machine,
      name: r.name,
      cwd: r.cwd,
      transcriptPath: r.transcript_path,
      pid: r.pid,
      status: r.status as 'busy' | 'idle' | 'ended',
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
      lastActivity: r.last_activity
    }));
  }

  addItems(items: ThreadItem[]): number {
    const stmt = this.db.prepare(
      `INSERT INTO items (id, session_id, kind, ts, text, source, ask_id, review_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
        item.reviewId ?? null
      );
      if (result.changes > 0) inserted++;
    }
    return inserted;
  }

  thread(sessionId: string, limit = 500): ThreadItem[] {
    const rows = this.db
      .prepare('SELECT * FROM items WHERE session_id = ? ORDER BY ts ASC LIMIT ?')
      .all(sessionId, limit) as Array<{
      id: string;
      session_id: string;
      kind: string;
      ts: number;
      text: string;
      source: string | null;
      ask_id: string | null;
      review_id: string | null;
    }>;

    return rows.map(r => ({
      id: r.id,
      sessionId: r.session_id,
      kind: r.kind as ThreadItem['kind'],
      ts: r.ts,
      text: r.text,
      source: r.source as 'app' | 'terminal' | undefined,
      askId: r.ask_id ?? undefined,
      reviewId: r.review_id ?? undefined
    }));
  }

  upsertAsk(a: Ask): void {
    this.db
      .prepare(
        `INSERT INTO asks (id, session_id, machine, kind, item_id, question, context,
                           options, blocked, since, state, answer_item_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
           answer_item_id = excluded.answer_item_id`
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
        a.answerItemId
      );
  }

  openAsks(): Ask[] {
    const rows = this.db.prepare("SELECT * FROM asks WHERE state = 'open'").all() as Array<{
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
    }>;

    return rows.map(r => ({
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
      answerItemId: r.answer_item_id
    }));
  }

  ask(id: string): Ask | null {
    const row = this.db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as
      | {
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
        }
      | undefined;

    if (!row) return null;

    return {
      id: row.id,
      sessionId: row.session_id,
      machine: row.machine,
      kind: row.kind as Ask['kind'],
      itemId: row.item_id,
      question: row.question,
      context: row.context,
      options: JSON.parse(row.options),
      blocked: row.blocked === 1,
      since: row.since,
      state: row.state as Ask['state'],
      answerItemId: row.answer_item_id
    };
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
    const rows = this.db.prepare('SELECT * FROM todos').all() as Array<{
      item_id: string;
      session_id: string;
      done: number;
      created_at: number;
    }>;

    return rows.map(r => ({
      itemId: r.item_id,
      sessionId: r.session_id,
      done: r.done === 1,
      createdAt: r.created_at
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
                              session_id, last_session_uuid)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           machine = excluded.machine,
           file = excluded.file,
           url = excluded.url,
           status = excluded.status,
           pending_notes = excluded.pending_notes,
           listening = excluded.listening,
           session_id = excluded.session_id,
           last_session_uuid = excluded.last_session_uuid`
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
        r.lastSessionUuid
      );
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
      lastSessionUuid: r.last_session_uuid
    }));
  }

  settings(): Settings {
    const row = this.db.prepare('SELECT data FROM settings WHERE id = 1').get() as
      | { data: string }
      | undefined;

    if (!row) return DEFAULT_SETTINGS;

    const stored = JSON.parse(row.data);
    return deepMerge(DEFAULT_SETTINGS, stored);
  }

  updateSettings(patch: DeepPartial<Settings>): void {
    const current = this.settings();
    const merged = deepMerge(current, patch);
    this.db
      .prepare(
        `INSERT INTO settings (id, data)
         VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data`
      )
      .run(JSON.stringify(merged));
  }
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
