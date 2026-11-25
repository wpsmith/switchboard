import type { DatabaseSync, StatementSync } from 'node:sqlite';
import type { Session } from '../../shared/types';
import { sinceMs, type SearchFilters, type SearchHit } from '../../shared/search';
import { matchSnippet, queryWords, wordScore } from '../../shared/search-match';

/** The newest candidate rows one stored search scores (plan Global Constraints). */
export const STORED_CAP = 2000;
/** The vocabulary terms one query word expands to, at most. */
export const TERMS_PER_WORD = 64;
/** How long the vocabulary scan is reused. */
export const VOCAB_TTL_MS = 60_000;
/** A hit's snippet window, in characters (main and worker). */
export const SNIP_WINDOW = 600;

type Row = { id: string; session_id: string; kind: string; ts: number; text: string; machine: string };

/** An FTS5 string: always double-quoted, with `"` doubled, so no query text is ever FTS syntax. */
const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

/**
 * Stored-message search (search spec 5.9): the agent and user items, through the items_fts index of migration 6.
 *
 * Each query word expands through the index's vocabulary with the shared matcher, so typos and dropped letters find
 * their FTS terms; the raw word is always added as a prefix term too. The newest STORED_CAP candidates are then scored and marked with `matchSnippet` (matchText's rule and snippet, as transcripts are).
 */
export class MessageSearch {
  /** term → number of documents, from items_vocab and then kept up to date from new items. */
  private vocab = new Map<string, number>();
  private vocabAt = -Infinity;
  /** `max(rowid)` of items the vocabulary has seen. */
  private vocabTop: number | null = null;
  /** Each word's kept terms, for the current vocabulary. */
  private expanded = new Map<string, string[]>();
  private statements = new Map<string, StatementSync>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * The stored messages matching every word, newest first, for sessions in `sessions` (others have nothing to open).
   * Hits of removed sessions are included; the caller splits them. `capped` says more than STORED_CAP rows matched.
   */
  search(words: string[], f: SearchFilters, sessions: Map<string, Session>): { hits: SearchHit[]; capped: boolean } {
    const ws = words.filter((w) => w.length > 0);
    if (!ws.length || !f.messages) return { hits: [], capped: false };
    const now = this.now();
    this.refreshVocab(now);

    const match = ws.map((w) => `(${[...this.terms(w).map(quote), `${quote(w)}*`].join(' OR ')})`).join(' AND ');
    const where = ['items_fts MATCH ?'];
    const params: (string | number)[] = [match];
    const since = sinceMs(f.since, now);
    if (Number.isFinite(since)) {
      where.push('i.ts >= ?');
      params.push(since);
    }
    if (f.machine !== 'all') {
      where.push('s.machine = ?');
      params.push(f.machine);
    }
    if (f.where !== 'all') {
      where.push(f.where === 'local' ? 's.machine = ?' : 's.machine != ?');
      params.push('local');
    }
    const sql = `SELECT i.id, i.session_id, i.kind, i.ts, i.text, s.machine
      FROM items_fts JOIN items i ON i.rowid = items_fts.rowid JOIN sessions s ON s.id = i.session_id
      WHERE ${where.join(' AND ')} ORDER BY i.ts DESC, i.rowid DESC LIMIT ?`;
    // One more than the cap tells a full page from a capped one.
    const rows = this.statement(sql).all(...params, STORED_CAP + 1) as Row[];
    const capped = rows.length > STORED_CAP;

    const hits: SearchHit[] = [];
    for (const r of capped ? rows.slice(0, STORED_CAP) : rows) {
      if (!sessions.has(r.session_id)) continue;
      const m = matchSnippet(ws, r.text, SNIP_WINDOW);
      if (!m) continue;
      hits.push({
        key: r.id,
        itemId: r.id,
        sessionId: r.session_id,
        machine: r.machine,
        source: 'message',
        role: r.kind === 'user' ? 'you' : 'claude',
        ts: r.ts,
        score: m.score,
        snippet: m.snippet
      });
    }
    return { hits, capped };
  }

  /**
   * Scans items_vocab at most once per VOCAB_TTL_MS (spec 5.11). In between, items added since the last look (one cheap
   * `max(rowid)`) are split with `queryWords` (unicode61's split) and counted in, so a typo of a word stored seconds ago
   * matches. Only a new term clears an expansion, and only of the words it scores for.
   * ponytail: the counts of known terms drift from FTS (deletes, a term's new documents not re-ranked in a kept 64) until
   * the next full scan; fine for ranking terms, rescan sooner if that ever matters.
   */
  private refreshVocab(now: number): void {
    const { top } = this.statement('SELECT max(rowid) AS top FROM items').get() as { top: number | null };
    if (now - this.vocabAt >= VOCAB_TTL_MS) {
      const rows = this.statement('SELECT term, doc FROM items_vocab').all() as { term: string; doc: number }[];
      this.vocab = new Map(rows.map((r) => [r.term, r.doc]));
      this.vocabAt = now;
      this.vocabTop = top;
      this.expanded.clear();
      return;
    }
    if (top === this.vocabTop) return;
    const added = this.statement(`SELECT text FROM items WHERE rowid > ? AND kind IN ('agent', 'user')`).all(this.vocabTop ?? 0) as { text: string }[];
    this.vocabTop = top;
    for (const { text } of added) {
      for (const term of queryWords(text)) {
        const doc = this.vocab.get(term);
        this.vocab.set(term, (doc ?? 0) + 1);
        if (doc === undefined) for (const w of this.expanded.keys()) if (wordScore(w, term) > 0) this.expanded.delete(w);
      }
    }
  }

  /** The vocabulary terms `w` matches: best score first, then most documents, at most TERMS_PER_WORD. */
  private terms(w: string): string[] {
    let kept = this.expanded.get(w);
    if (!kept) {
      const scored: { term: string; score: number; doc: number }[] = [];
      for (const [term, doc] of this.vocab) {
        const score = wordScore(w, term);
        if (score > 0) scored.push({ term, score, doc });
      }
      scored.sort((a, b) => b.score - a.score || b.doc - a.doc);
      kept = scored.slice(0, TERMS_PER_WORD).map((t) => t.term);
      this.expanded.set(w, kept);
    }
    return kept;
  }

  private statement(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
}
