// grepPattern and SEARCH_SH (search spec 5.9), run with the real local sh, find, xargs and grep (BSD on a Mac, GNU on
// Linux) on a temp folder of synthetic transcripts. Nothing here is mocked.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BATCH_FILES, MAX_VARIANT_LETTERS, PER_FILE, SEARCH_SH, grepPattern, parseGrepLine, parseMarker } from '../../../src/main/search/grep';
import { queryWords } from '../../../src/shared/search-match';

const FIXTURES = path.join(__dirname, '../../fixtures/search');
const SPEC = path.join(__dirname, '../../../docs/specs/2026-11-23-search-design.md');
const A001 = '5e1d0c2a-7a00-4000-8000-00000000a001.jsonl';

/** Whether the real `grep -Ei` finds `pattern` in `text`. */
const greps = (pattern: string, text: string) => spawnSync('grep', ['-Ei', '-e', pattern], { input: text }).status === 0;

let tmp: string;
let root: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-search-grep-'));
  root = path.join(tmp, 'projects');
  fs.cpSync(FIXTURES, path.join(root, '-Users-me-Projects-demo'), { recursive: true });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Runs SEARCH_SH as TranscriptSearch will: the script is fixed text, every value a positional argument. */
function run(args: string[], opts: { cwd?: string; home?: string } = {}) {
  const r = spawnSync('sh', ['-c', SEARCH_SH, 'sh', ...args], {
    cwd: opts.cwd ?? tmp,
    env: { ...process.env, HOME: opts.home ?? tmp },
    encoding: 'utf8'
  });
  const out = r.stdout.split('\n').filter(Boolean);
  return { status: r.status, out, hits: out.map(parseGrepLine).filter((h) => h !== null), stderr: r.stderr };
}

describe('grepPattern', () => {
  test.each(['tmeout', 'timout', 'tiemout', 'timeoxt', 'timeoutt'])('%s finds "timeout" with the real grep -Ei', (typo) => {
    expect(greps(grepPattern(typo), 'a timeout here')).toBe(true);
  });

  test('kubernetes does not find "timeout"; the word itself is found case-blind', () => {
    expect(greps(grepPattern('kubernetes'), 'a timeout here')).toBe(false);
    expect(greps(grepPattern('timeout'), 'A TIMEOUT here')).toBe(true);
  });

  test('the word first, then each one-edit variant once; under 4 letters only the word', () => {
    const alts = grepPattern('abcd').split('|');
    expect(alts[0]).toBe('abcd');
    expect(new Set(alts).size).toBe(alts.length);
    expect(alts).toEqual(expect.arrayContaining(['.bcd', 'abc.', '.abcd', 'abcd.', 'ab.cd', 'bcd', 'abc', 'bacd', 'abdc']));
    // 1 + 4 substitutions + 5 insertions + 4 deletions + 3 swaps, all different here.
    expect(alts).toHaveLength(17);
    expect(grepPattern('cat')).toBe('cat');
    // Doubled letters give the same deletion or swap once.
    expect(grepPattern('aabb').split('|').filter((a) => a === 'abb')).toHaveLength(1);
  });

  test('a word over MAX_VARIANT_LETTERS letters is only itself, so the argument stays far under 128 KB', () => {
    expect(MAX_VARIANT_LETTERS).toBe(32);
    const w32 = 'a1'.repeat(16);
    expect(grepPattern(w32).split('|').length).toBeGreaterThan(100);
    expect(grepPattern(w32).length).toBeLessThan(8 * 1024);
    const long = 'x7'.repeat(100);
    expect(grepPattern(long)).toBe(long);
  });
});

describe('parseGrepLine and the markers', () => {
  test('file:line:json', () => {
    expect(parseGrepLine('/r/p/a.jsonl:12:{"type":"user","x":"a:3:{b"}')).toEqual({ file: '/r/p/a.jsonl', line: 12, json: '{"type":"user","x":"a:3:{b"}' });
    expect(parseGrepLine('@@total 3')).toBeNull();
    expect(parseGrepLine('/r/p/a.jsonl:12:not json')).toBeNull();
  });

  test('@@total N and @@done K', () => {
    expect(parseMarker('@@total 12')).toEqual({ total: 12 });
    expect(parseMarker('@@done 64')).toEqual({ done: 64 });
    expect(parseMarker('/r/a.jsonl:1:{}')).toBeNull();
  });
});

// Each run spawns real shells, and the Mac runs them slowly under load (one took 30 s at load ~90): the runs the cases
// share happen once, in beforeAll, and every test and hook here gets 90 s.
describe('SEARCH_SH', { timeout: 90_000 }, () => {
  let plain: ReturnType<typeof run>, typo: ReturnType<typeof run>, skip: ReturnType<typeof run>, home: ReturnType<typeof run>;
  beforeAll(() => {
    plain = run([root, grepPattern('timeout'), '0']);
    typo = run([root, grepPattern('tiemout'), '0']);
    skip = run([root, grepPattern('timeout'), '1']);
    const dir = path.join(tmp, 'home');
    fs.cpSync(FIXTURES, path.join(dir, '.claude/projects/-Users-me-Projects-demo'), { recursive: true });
    home = run(['', grepPattern('timeout'), '0'], { home: dir });
  }, 90_000);

  test('is the spec 5.9 script, with PER_FILE 200 and BATCH_FILES 64', () => {
    expect(PER_FILE).toBe(200);
    expect(BATCH_FILES).toBe(64);
    const spec = fs.readFileSync(SPEC, 'utf8');
    const block = spec.slice(spec.indexOf('The script, `SEARCH_SH`')).match(/```sh\n([\s\S]*?)\n\s*```/)![1];
    expect(SEARCH_SH).toBe(block.replace(/^ {4}/gm, ''));
  });

  test('prints @@total, the hits as file:line:json, and @@done per batch; exit 0', () => {
    const r = plain;
    expect(r.status).toBe(0);
    expect(r.out[0]).toBe('@@total 2');
    expect(r.out.at(-1)).toBe('@@done 2');
    expect(r.hits.map((h) => path.basename(h.file))).toEqual(Array(7).fill(A001));
    expect(r.hits.map((h) => h.line).sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.hits.every((h) => JSON.parse(h.json).uuid)).toBe(true);
  });

  test('a typo still finds the lines', () => {
    expect(typo.hits).toHaveLength(7);
  });

  test('skip=1 drops tool_result lines', () => {
    expect(skip.status).toBe(0);
    expect(skip.hits.map((h) => h.line).sort()).toEqual([1, 2, 3, 5, 6, 7]);
    expect(skip.out.at(-1)).toBe('@@done 2');
  });

  test('an empty root means $HOME/.claude/projects', () => {
    expect(home.out[0]).toBe('@@total 2');
    expect(home.hits).toHaveLength(7);
  });

  test('a missing root gives @@total 0 and exit 0', () => {
    expect(run([path.join(tmp, 'nope'), 'timeout', '0'])).toMatchObject({ status: 0, out: ['@@total 0'] });
  });

  test('more files than BATCH_FILES go in several batches, each with its @@done', () => {
    const many = path.join(tmp, 'many');
    fs.mkdirSync(many);
    for (let n = 0; n < BATCH_FILES + 6; n++) fs.writeFileSync(path.join(many, `${n}.jsonl`), '{"type":"system","content":"timeout"}\n');
    const r = run([many, 'timeout', '0']);
    expect(r.out[0]).toBe(`@@total ${BATCH_FILES + 6}`);
    const done = r.out.map(parseMarker).flatMap((m) => (m && 'done' in m ? [m.done] : []));
    expect(done.reduce((a, b) => a + b, 0)).toBe(BATCH_FILES + 6);
    expect(done.length).toBeGreaterThan(1);
    expect(r.hits).toHaveLength(BATCH_FILES + 6);
  });

  describe('review focus 3: query text is never shell', () => {
    const queries = ['$(touch x)', "'; rm", '`touch y` "; touch z; " timeout'];

    test.each(queries)('%s normalises to plain words and a plain pattern', (q) => {
      for (const w of queryWords(q)) expect(grepPattern(w)).toMatch(/^[\p{L}\p{N}.|]+$/u);
    });

    test.each(queries)('%s, as the pattern and as the root, runs nothing', (q) => {
      const cwd = fs.mkdtempSync(path.join(tmp, 'inj-'));
      const words = queryWords(q).sort((a, b) => b.length - a.length);
      for (const args of [[root, grepPattern(words[0] ?? ''), '0'], [root, q, '0'], [q, 'timeout', '1'], [root, 'timeout', q]]) {
        const r = run(args, { cwd, home: cwd });
        expect(r.status === 0 || r.status === 1 || r.status === 123, r.stderr).toBe(true);
      }
      expect(fs.readdirSync(cwd)).toEqual([]);
    });
  });
});
