import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InsightsDb, type CachedRefinement } from '../../../src/main/claude-settings/insights-db';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sb-insights-'));
  file = join(dir, 'insights.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SETTINGS = '/Users/me/Projects/demo/api-7a/.claude/settings.local.json';

describe('InsightsDb', () => {
  it('keeps the earlier since and the later last_matched', () => {
    const db = new InsightsDb(file);
    expect(db.history(SETTINGS)).toEqual({ since: null, lastMatched: {} });
    db.recordScan(SETTINGS, 2000, { 'Bash(npm test:*)': 5000, 'Bash(git:*)': 3000 });
    db.recordScan(SETTINGS, 3000, { 'Bash(npm test:*)': 4000, 'Bash(git:*)': 6000 });
    db.recordScan(SETTINGS, null, {});
    expect(db.history(SETTINGS)).toEqual({ since: 2000, lastMatched: { 'Bash(npm test:*)': 5000, 'Bash(git:*)': 6000 } });
    db.recordScan(SETTINGS, 1000, {});
    expect(db.history(SETTINGS).since).toBe(1000);
    db.close();
  });

  it('round-trips the model cache', () => {
    const db = new InsightsDb(file);
    expect(db.cached('/p')).toBeNull();
    const v: CachedRefinement = { model: 'qwen3:8b', rules: [{ rule: 'Bash(npm test:*)', list: 'allow', risk: 'low', what: 'Runs the tests' }], summary: 'ok' };
    db.setCached('/p', 'k1', v);
    expect(db.cached('/p')).toEqual({ key: 'k1', value: v });
    db.setCached('/p', 'k2', { model: 'm', rules: [] });
    expect(db.cached('/p')).toEqual({ key: 'k2', value: { model: 'm', rules: [] } });
    db.close();
  });

  it('refuses a cache value carrying anything but rules, risks and text', () => {
    const db = new InsightsDb(file);
    const rule = { rule: 'Bash(npm test:*)', list: 'allow', risk: 'low', what: 'Runs the tests', command: 'npm test' };
    expect(() => db.setCached('/p', 'k', { model: 'm', rules: [rule] } as unknown as CachedRefinement)).toThrow();
    expect(() => db.setCached('/p', 'k', { model: 'm', rules: [], uses: ['npm test'] } as unknown as CachedRefinement)).toThrow();
    expect(db.cached('/p')).toBeNull();
    db.close();
  });

  it('is mode 0600 and keeps its rows when reopened', () => {
    let db = new InsightsDb(file);
    db.recordScan(SETTINGS, 1000, { Bash: 2000 });
    db.setCached('/p', 'k', { model: 'm', rules: [] });
    db.close();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    db = new InsightsDb(file);
    expect(db.history(SETTINGS)).toEqual({ since: 1000, lastMatched: { Bash: 2000 } });
    expect(db.cached('/p')?.key).toBe('k');
    db.close();
  });
});
