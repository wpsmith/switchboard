// grepPattern, parseGrepLine/parseMarker and SEARCH_SH's text (search spec 5.9): pure checks, no processes. Running the
// real sh, find, xargs and grep on transcripts is tests/integration/search-grep.int.test.ts: a unit step at load 100-400
// waited minutes for those shells, with no retry.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { BATCH_FILES, MAX_VARIANT_LETTERS, PER_FILE, SEARCH_SH, grepPattern, parseGrepLine, parseMarker } from '../../../src/main/search/grep';
import { queryWords } from '../../../src/shared/search-match';

const SPEC = path.join(__dirname, '../../../docs/specs/2026-11-23-search-design.md');

describe('grepPattern', () => {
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

describe('SEARCH_SH', () => {
  test('is the spec 5.9 script, with PER_FILE 200 and BATCH_FILES 64', () => {
    expect(PER_FILE).toBe(200);
    expect(BATCH_FILES).toBe(64);
    const spec = fs.readFileSync(SPEC, 'utf8');
    const block = spec.slice(spec.indexOf('The script, `SEARCH_SH`')).match(/```sh\n([\s\S]*?)\n\s*```/)![1];
    expect(SEARCH_SH).toBe(block.replace(/^ {4}/gm, ''));
  });

  test.each(['$(touch x)', "'; rm", '`touch y` "; touch z; " timeout'])('%s normalises to plain words and a plain pattern (review focus 3)', (q) => {
    for (const w of queryWords(q)) expect(grepPattern(w)).toMatch(/^[\p{L}\p{N}.|]+$/u);
  });
});
