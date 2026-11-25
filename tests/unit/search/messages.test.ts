// MessageSearch (search spec 5.9): stored agent and user items through the FTS5 index, on a real node:sqlite database.
import { describe, expect, test } from 'vitest';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import { MessageSearch, STORED_CAP, TERMS_PER_WORD, VOCAB_TTL_MS } from '../../../src/main/search/messages';
import { queryWords } from '../../../src/shared/search-match';
import { DEFAULT_FILTERS, type SearchFilters } from '../../../src/shared/search';
import type { Session, ThreadItem } from '../../../src/shared/types';

const NOW = new Date(2026, 10, 23, 15, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const session = (id: string, machine = 'local', extra: Partial<Session> = {}): Session => ({
  id, machine, name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`,
  pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: NOW, ...extra
});

const item = (id: string, sessionId: string, kind: ThreadItem['kind'], ts: number, text: string): ThreadItem => ({ id, sessionId, kind, ts, text });

/** A fresh in-memory store, the sessions map the caller passes, and a MessageSearch whose clock the test moves. */
function setup(sessions: Session[]) {
  const db = openDb(':memory:');
  const repo = new Repo(db);
  for (const s of sessions) repo.upsertSession(s);
  const clock = { now: NOW };
  const ms = new MessageSearch(db, () => clock.now);
  const map = new Map(sessions.map((s) => [s.id, s]));
  const search = (q: string | string[], f: Partial<SearchFilters> = {}) =>
    ms.search(typeof q === 'string' ? queryWords(q) : q, { ...DEFAULT_FILTERS, ...f }, map);
  return { db, repo, clock, ms, map, search };
}

describe('MessageSearch', () => {
  test('the plan values', () => {
    expect(STORED_CAP).toBe(2000);
    expect(TERMS_PER_WORD).toBe(64);
    expect(VOCAB_TTL_MS).toBe(60_000);
  });

  test('migratoin lock finds "migration lock", in any order, with every word required', () => {
    const { repo, search } = setup([session('api-7a')]);
    repo.addItems([
      item('m1', 'api-7a', 'agent', NOW - HOUR, 'Took the migration lock before step 6.'),
      item('m2', 'api-7a', 'user', NOW - 2 * HOUR, 'Lock the table, then run the migration.'),
      item('m3', 'api-7a', 'agent', NOW - 3 * HOUR, 'The migration finished.'),
      item('m4', 'api-7a', 'tools', NOW - 4 * HOUR, 'Ran 1 tool: migration lock')
    ]);
    const { hits, capped } = search('migratoin lock');
    expect(capped).toBe(false);
    expect(hits.map((h) => h.key)).toEqual(['m1', 'm2']);
    const [h] = hits;
    expect(h).toMatchObject({ key: 'm1', itemId: 'm1', sessionId: 'api-7a', machine: 'local', source: 'message', role: 'claude', ts: NOW - HOUR });
    expect(hits[1].role).toBe('you');
    // migratoin is one typo (2), lock is a substring (3).
    expect(h.score).toBe(5);
    const text = 'Took the migration lock before step 6.';
    expect(h.snippet).toEqual({ text, ranges: [[9, 18], [19, 23]], before: false, after: false });
  });

  test('ci finds "cicd" (prefix)', () => {
    const { repo, search } = setup([session('api-7a')]);
    repo.addItems([item('c1', 'api-7a', 'agent', NOW, 'The cicd pipeline is green.'), item('c2', 'api-7a', 'agent', NOW, 'Picked a fix.')]);
    expect(search('ci').hits.map((h) => h.key)).toEqual(['c1']);
  });

  test('a long message gives a snippet of SNIP_WINDOW characters around the match', () => {
    const { repo, search } = setup([session('api-7a')]);
    const text = `${'filler words here '.repeat(60)}the timeout came back ${'more filler '.repeat(80)}`;
    repo.addItems([item('long', 'api-7a', 'agent', NOW, text)]);
    const [h] = search('timeout').hits;
    expect(h.snippet.text.length).toBe(600);
    expect(h.snippet.before).toBe(true);
    expect(h.snippet.after).toBe(true);
    const [a, b] = h.snippet.ranges[0];
    expect(h.snippet.text.slice(a, b)).toBe('timeout');
  });

  test('a match deep inside a ~1500-word message is still found, scored and marked', () => {
    const { repo, search } = setup([session('api-7a')]);
    const filler = Array.from({ length: 1500 }, (_, n) => ['the', 'worker', 'thread', 'and', 'retried'][n % 5]).join(' ');
    // An early one-typo word (2), then the exact word near the end (3): the score is the exact word's.
    repo.addItems([item('deep', 'api-7a', 'agent', NOW, `Saw a migratoin. ${filler} Then the migration lock held. ${filler.slice(0, 200)}`)]);
    const [h] = search('migration lock').hits;
    expect(h.score).toBe(6);
    expect(h.snippet.before).toBe(false);
    const marked = h.snippet.ranges.map(([a, b]) => h.snippet.text.slice(a, b));
    expect(marked).toEqual(['migratoin']);
    // Only the exact word deep in the text: found, and the snippet is around it.
    const [d] = search('held').hits;
    expect(d.snippet.before).toBe(true);
    expect(d.snippet.ranges.map(([a, b]) => d.snippet.text.slice(a, b))).toEqual(['held']);
  });

  describe('filters', () => {
    const sessions = [session('api-7a', 'local'), session('docs-91', 'build-box'), session('eval-12', 'gpu-box')];
    function seeded() {
      const s = setup(sessions);
      s.repo.addItems([
        item('l-new', 'api-7a', 'agent', NOW - HOUR, 'retry the flaky test'),
        item('l-old', 'api-7a', 'agent', NOW - 10 * DAY, 'retry the flaky test'),
        item('b-new', 'docs-91', 'agent', NOW - 2 * HOUR, 'retry the flaky test'),
        item('g-mid', 'eval-12', 'user', NOW - 3 * DAY, 'retry the flaky test')
      ]);
      return s;
    }
    const keys = (r: { hits: { key: string }[] }) => r.hits.map((h) => h.key);

    test('machine', () => {
      const { search } = seeded();
      expect(keys(search('flaky'))).toEqual(['l-new', 'b-new', 'g-mid', 'l-old']);
      expect(keys(search('flaky', { machine: 'build-box' }))).toEqual(['b-new']);
      expect(keys(search('flaky', { machine: 'local' }))).toEqual(['l-new', 'l-old']);
      expect(keys(search('flaky', { machine: 'nowhere' }))).toEqual([]);
    });

    test('where', () => {
      const { search } = seeded();
      expect(keys(search('flaky', { where: 'local' }))).toEqual(['l-new', 'l-old']);
      expect(keys(search('flaky', { where: 'remote' }))).toEqual(['b-new', 'g-mid']);
      expect(search('flaky', { where: 'remote' }).hits.map((h) => h.machine)).toEqual(['build-box', 'gpu-box']);
    });

    test('since', () => {
      const { search } = seeded();
      expect(keys(search('flaky', { since: 'today' }))).toEqual(['l-new', 'b-new']);
      expect(keys(search('flaky', { since: '7d' }))).toEqual(['l-new', 'b-new', 'g-mid']);
      expect(keys(search('flaky', { since: '30d' }))).toEqual(['l-new', 'b-new', 'g-mid', 'l-old']);
    });

    test('messages off, or no words, gives nothing', () => {
      const { search } = seeded();
      expect(search('flaky', { messages: false })).toEqual({ hits: [], capped: false });
      expect(search([])).toEqual({ hits: [], capped: false });
      expect(search('  ...  ')).toEqual({ hits: [], capped: false });
    });
  });

  test("a trashed session's hits come back, under that session, for the caller to split", () => {
    const { repo, search, map } = setup([session('api-7a'), session('old-3d', 'local', { trashedAt: NOW - DAY })]);
    repo.addItems([item('k', 'api-7a', 'agent', NOW - HOUR, 'cache warmed'), item('r', 'old-3d', 'agent', NOW - 2 * HOUR, 'cache cold')]);
    const { hits } = search('cache');
    expect(hits.map((h) => [h.key, h.sessionId])).toEqual([['k', 'api-7a'], ['r', 'old-3d']]);
    expect(hits.filter((h) => map.get(h.sessionId)?.trashedAt != null).map((h) => h.key)).toEqual(['r']);
    // Same when Include removed is on: the split is the caller's.
    expect(search('cache', { removed: true }).hits).toHaveLength(2);
  });

  test("an item of a session the caller doesn't list is dropped: there is nothing to open", () => {
    const { db, repo, map, ms } = setup([session('api-7a'), session('ingest-4c')]);
    repo.addItems([item('a', 'api-7a', 'agent', NOW, 'vector store'), item('b', 'ingest-4c', 'agent', NOW, 'vector store')]);
    map.delete('ingest-4c');
    expect(ms.search(['vector'], DEFAULT_FILTERS, map).hits.map((h) => h.key)).toEqual(['a']);
    db.close();
  });

  test('2,500 matching rows give the newest 2000, capped', () => {
    const { repo, search } = setup([session('api-7a')]);
    repo.addItems(Array.from({ length: 2500 }, (_, n) => item(`n${n}`, 'api-7a', n % 2 ? 'agent' : 'user', NOW - n * 1000, `build ${n} passed`)));
    const { hits, capped } = search('build');
    expect(capped).toBe(true);
    expect(hits).toHaveLength(2000);
    expect(Math.min(...hits.map((h) => h.ts))).toBe(NOW - 1999 * 1000);
    expect(hits[0].key).toBe('n0');
    // Exactly the cap is not capped.
    const small = setup([session('api-7a')]);
    small.repo.addItems(Array.from({ length: 2000 }, (_, n) => item(`n${n}`, 'api-7a', 'agent', NOW - n, `build ${n}`)));
    expect(small.search('build')).toMatchObject({ capped: false });
    expect(small.search('build').hits).toHaveLength(2000);
  });

  test('a typo of a word stored after the vocabulary was cached matches at once: new items refresh it', () => {
    const { repo, search } = setup([session('api-7a')]);
    repo.addItems([item('o', 'api-7a', 'agent', NOW, 'nothing yet')]);
    expect(search('nothing').hits).toHaveLength(1); // caches the vocabulary
    repo.addItems([item('z', 'api-7a', 'agent', NOW, 'the zebrafish assay ran')]);
    expect(search('zebrafsh').hits.map((h) => h.key)).toEqual(['z']);
    expect(search('zebra').hits.map((h) => h.key)).toEqual(['z']);
  });

  test('new items update the vocabulary without a scan; only a new term clears the expansions it could join', () => {
    const { db, repo, ms, search } = setup([session('api-7a')]);
    repo.addItems([item('o', 'api-7a', 'agent', NOW, 'nothing yet')]);
    // SPY (not a mock): counts the full vocabulary scans on the real database.
    let scans = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const s = prepare(sql);
      if (!sql.includes('items_vocab')) return s;
      const all = s.all.bind(s);
      return Object.assign(s, { all: (...a: any[]) => (scans++, all(...a)) });
    };
    search('nothng');
    search('zebrafsh');
    const expanded = (ms as any).expanded as Map<string, string[]>;
    const nothing = expanded.get('nothng');
    expect(nothing).toEqual(['nothing']);
    // Non-indexed kinds and already-known words leave every expansion cached.
    repo.addItems([item('t', 'api-7a', 'tools', NOW, 'Ran 1 tool: zebrafish'), item('r', 'api-7a', 'receipt', NOW, 'zebrafish')]);
    repo.addItems([item('o2', 'api-7a', 'user', NOW, 'nothing yet, again')]);
    search('nothng');
    expect(expanded.get('nothng')).toBe(nothing);
    expect(expanded.has('zebrafsh')).toBe(true);
    // A new term clears only the expansions it could join.
    repo.addItems([item('z', 'api-7a', 'agent', NOW, 'the zebrafish assay ran')]);
    expect(search('zebrafsh').hits.map((h) => h.key)).toEqual(['z']);
    expect(expanded.get('nothng')).toBe(nothing);
    expect(scans).toBe(1);
  });

  test('with no new items the vocabulary is reused until VOCAB_TTL_MS', () => {
    const { db, repo, clock, search } = setup([session('api-7a')]);
    repo.addItems([item('o', 'api-7a', 'agent', NOW, 'nothing yet')]);
    // SPY (not a mock): counts the vocabulary scans on the real database.
    let scans = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const s = prepare(sql);
      if (!sql.includes('items_vocab')) return s;
      const all = s.all.bind(s);
      return Object.assign(s, { all: (...a: any[]) => (scans++, all(...a)) });
    };
    search('nothing');
    search('nothng');
    clock.now += VOCAB_TTL_MS - 1;
    search('nothing');
    expect(scans).toBe(1);
    clock.now += 1;
    search('nothing');
    expect(scans).toBe(2);
  });

  test('each word expands to at most TERMS_PER_WORD terms, best score then most documents first', () => {
    const { repo, clock, search } = setup([session('api-7a')]);
    // 100 terms that contain "tok" (score 3), each in one item; "tokq" is in many items but is the same score.
    repo.addItems(Array.from({ length: 100 }, (_, n) => item(`t${n}`, 'api-7a', 'agent', NOW - n, `tok${n}x`)));
    // Prefix matching still finds every one, so the cap never loses an exact-prefix hit.
    expect(search('tok').hits).toHaveLength(100);
    // "wxyq" is one typo (2) from 100 one-document terms "wxyz…", and from "wxyzpopular" in 5 documents; it is inside
    // "zzwxyqzz" (3, one document). The kept 64 are the 3, then the popular 2, then 62 of the rest.
    repo.addItems(Array.from({ length: 100 }, (_, n) => item(`w${n}`, 'api-7a', 'agent', NOW - 1000 - n, `wxyz${String.fromCharCode(97 + (n % 26))}${n}`)));
    repo.addItems(Array.from({ length: 5 }, (_, n) => item(`p${n}`, 'api-7a', 'agent', NOW - 2000 - n, 'wxyzpopular')));
    repo.addItems([item('zz', 'api-7a', 'agent', NOW - 3000, 'zzwxyqzz')]);
    clock.now += VOCAB_TTL_MS;
    const keys = search('wxyq').hits.map((h) => h.key);
    expect(keys).toHaveLength(1 + 5 + (TERMS_PER_WORD - 2));
    expect(keys).toEqual(expect.arrayContaining(['zz', 'p0', 'p1', 'p2', 'p3', 'p4']));
  });

  describe('review focus 3: query text never becomes FTS syntax', () => {
    function seeded() {
      const s = setup([session('api-7a')]);
      s.repo.addItems([
        item('said', 'api-7a', 'agent', NOW - 1, 'he said "x" twice'),
        item('ab', 'api-7a', 'agent', NOW - 2, 'alpha beta'),
        item('near', 'api-7a', 'agent', NOW - 3, 'near alpha beta'),
        item('aorb', 'api-7a', 'agent', NOW - 4, 'alpha or beta'),
        item('foo', 'api-7a', 'agent', NOW - 5, 'foobar baz'),
        item('xm', 'api-7a', 'user', NOW - 6, 'x marks it')
      ]);
      return s;
    }
    const cases: [string, string[]][] = [
      ['he said "x"', ['said']],
      ['foo*', ['foo']],
      ['NEAR(a b)', ['near']],
      ['-x', ['said', 'xm']],
      ['a OR b', ['aorb']]
    ];
    for (const [q, want] of cases) {
      test(`${q} through queryWords`, () => {
        const { search } = seeded();
        expect(search(q).hits.map((h) => h.key)).toEqual(want);
      });
      test(`${q} as one raw word doesn't throw`, () => {
        const { search } = seeded();
        expect(() => search([q])).not.toThrow();
        expect(() => search([q, '"', '""', '*', 'AND', 'NOT', ')('])).not.toThrow();
      });
    }
  });

  test.skipIf(!process.env.SB_PERF)('timing: 200k synthetic items (logged, not asserted)', () => {
    const sessions = Array.from({ length: 200 }, (_, n) => session(`s${n}`, n % 3 ? 'local' : 'build-box'));
    const { db, repo, search } = setup(sessions);
    const words = ['migration', 'deploy', 'cache', 'timeout', 'retry', 'lock', 'vector', 'build', 'review', 'index', 'schema', 'worker',
      'stream', 'parser', 'token', 'session', 'remote', 'branch', 'commit', 'thread'];
    let seed = 7;
    const rnd = (k: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % k;
    const t0 = performance.now();
    db.exec('BEGIN');
    const items: ThreadItem[] = [];
    for (let n = 0; n < 200_000; n++) {
      const text = Array.from({ length: 12 }, () => `${words[rnd(words.length)]}${rnd(4) ? '' : rnd(500)}`).join(' ');
      items.push(item(`i${n}`, `s${n % 200}`, n % 2 ? 'agent' : 'user', NOW - n * 1000, text));
      if (items.length === 10_000) repo.addItems(items.splice(0));
    }
    db.exec('COMMIT');
    const seeded = performance.now() - t0;
    const t1 = performance.now();
    search('migratoin lock'); // cold vocabulary
    const cold = performance.now() - t1;
    const t2 = performance.now();
    const r = search('migratoin lock');
    const warm = performance.now() - t2;
    const t3 = performance.now();
    search('vectr', { since: '7d' });
    const warm2 = performance.now() - t3;
    // An active agent stores items between keystrokes: a tools summary and a message with a new word.
    // The best of 5, as the Mac's load is noisy.
    let afterInsert = Infinity;
    for (let k = 0; k < 5; k++) {
      repo.addItems([item(`new-t${k}`, 's0', 'tools', NOW, 'Ran 1 tool: Bash'), item(`new-a${k}`, 's0', 'agent', NOW, `migration quuxlet${k} done`)]);
      const t4 = performance.now();
      search('migratoin lock');
      afterInsert = Math.min(afterInsert, performance.now() - t4);
    }
    console.info(`[search timing] 200k items seeded in ${seeded.toFixed(0)} ms; cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(1)} ms ` +
      `(${r.hits.length} hits, capped ${r.capped}), warm narrow ${warm2.toFixed(1)} ms, after 2 inserts (best of 5) ${afterInsert.toFixed(1)} ms`);
    expect(r.hits.length).toBeGreaterThan(0);
  }, 120_000);

  test.skipIf(!process.env.SB_PERF).each([200, 1500])('timing: 2000 candidate rows of ~%i words (logged, not asserted)', (length) => {
    const { repo, search } = setup([session('s0')]);
    const vocab = ['migration', 'deployment', 'configuration', 'environment', 'repository', 'authentication', 'performance',
      'the', 'and', 'with', 'before', 'after', 'lockfile', 'transaction', 'database', 'connection', 'timeout', 'retrying',
      'implementation', 'dependencies', 'integration', 'serialization', 'background', 'worker', 'thread', 'listener'];
    let seed = 11;
    const rnd = (k: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % k;
    const items: ThreadItem[] = [];
    for (let n = 0; n < 2000; n++) {
      const text = ['migration', 'lock', ...Array.from({ length: length - 2 }, () => vocab[rnd(vocab.length)])].join(' ');
      items.push(item(`i${n}`, 's0', 'agent', NOW - n * 1000, text));
    }
    repo.addItems(items);
    search('migratoin lock'); // the vocabulary, cold
    const time = (q: string) => {
      let best = Infinity, hits = 0;
      for (let k = 0; k < 3; k++) {
        const t = performance.now();
        hits = search(q).hits.length;
        best = Math.min(best, performance.now() - t);
      }
      return `${q}: ${best.toFixed(0)} ms (${hits} hits)`;
    };
    console.info(`[search timing] 2000 rows x ${length} words, best of 3: ${['migratoin lock', 'migration', 'deploymnet configuraiton'].map(time).join('; ')}`);
  }, 300_000);
});
