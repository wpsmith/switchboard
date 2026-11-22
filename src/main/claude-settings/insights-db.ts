import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Risk } from '../../shared/claude-settings';

/** The model's refinement for a project, as cached. Rules, risks and the model's text: never commands (plan Task 6). */
export interface CachedRefinement {
  model: string;
  rules: { rule: string; list: 'allow' | 'deny'; risk: Risk; what: string }[];
  summary?: string;
}

const VALUE_KEYS = new Set(['model', 'rules', 'summary']);
const RULE_KEYS = new Set(['rule', 'list', 'risk', 'what']);

/** Insights' own SQLite file (`paths.insightsDb`, mode 0600): rule history for "unused in 90 days", and the model cache. */
export class InsightsDb {
  private db: DatabaseSync;

  constructor(file: string) {
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600); // an existing file, or a umask that dropped bits
    this.db = new DatabaseSync(file);
    if ((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version < 1) {
      this.db.exec(`
        CREATE TABLE rule_history (file TEXT NOT NULL, rule TEXT NOT NULL, last_matched INTEGER NOT NULL, PRIMARY KEY (file, rule));
        CREATE TABLE scan_history (file TEXT PRIMARY KEY, since INTEGER NOT NULL);
        CREATE TABLE model_cache (project TEXT PRIMARY KEY, key TEXT NOT NULL, value TEXT NOT NULL);
        PRAGMA user_version = 1;
      `);
    }
  }

  history(file: string): { since: number | null; lastMatched: Record<string, number> } {
    const s = this.db.prepare('SELECT since FROM scan_history WHERE file = ?').get(file) as { since: number } | undefined;
    const rows = this.db.prepare('SELECT rule, last_matched FROM rule_history WHERE file = ?').all(file) as {
      rule: string;
      last_matched: number;
    }[];
    return { since: s?.since ?? null, lastMatched: Object.fromEntries(rows.map((r) => [r.rule, r.last_matched])) };
  }

  /** `since` only ever moves earlier; `last_matched` only later. */
  recordScan(file: string, oldest: number | null, matched: Record<string, number>): void {
    this.db.exec('BEGIN');
    try {
      if (oldest !== null) {
        this.db
          .prepare('INSERT INTO scan_history (file, since) VALUES (?, ?) ON CONFLICT(file) DO UPDATE SET since = min(since, excluded.since)')
          .run(file, oldest);
      }
      const up = this.db.prepare(
        'INSERT INTO rule_history (file, rule, last_matched) VALUES (?, ?, ?) ' +
          'ON CONFLICT(file, rule) DO UPDATE SET last_matched = max(last_matched, excluded.last_matched)'
      );
      for (const [rule, ts] of Object.entries(matched)) up.run(file, rule, ts);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  cached(project: string): { key: string; value: CachedRefinement } | null {
    const r = this.db.prepare('SELECT key, value FROM model_cache WHERE project = ?').get(project) as
      | { key: string; value: string }
      | undefined;
    return r ? { key: r.key, value: JSON.parse(r.value) as CachedRefinement } : null;
  }

  /** Throws on any key beyond the type's, so a command can't reach the cache by construction. */
  setCached(project: string, key: string, value: CachedRefinement): void {
    const extra = Object.keys(value).find((k) => !VALUE_KEYS.has(k));
    if (extra) throw new Error(`insights cache: unexpected key ${extra}`);
    if (!Array.isArray(value.rules)) throw new Error('insights cache: rules must be a list');
    for (const r of value.rules) {
      const bad = Object.keys(r).find((k) => !RULE_KEYS.has(k));
      if (bad) throw new Error(`insights cache: unexpected rule key ${bad}`);
    }
    this.db
      .prepare('INSERT INTO model_cache (project, key, value) VALUES (?, ?, ?) ON CONFLICT(project) DO UPDATE SET key = excluded.key, value = excluded.value')
      .run(project, key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }
}
