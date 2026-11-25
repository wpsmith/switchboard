import { describe, it, expect } from 'vitest';
import { normalize, queryWords, wordScore, matchText, matchSnippet, snippet, parseTokens, withinOneEdit } from '../../../src/shared/search-match.js';

describe('normalize', () => {
  it('strips combining marks and lowercases', () => {
    expect(normalize('Café')).toBe('cafe');
    expect(normalize('HELLO')).toBe('hello');
    expect(normalize('Zürich')).toBe('zurich');
  });
});

describe('queryWords', () => {
  it('normalises, splits, deduplicates and drops empties', () => {
    expect(queryWords('lock migration')).toEqual(['lock', 'migration']);
    expect(queryWords('  lock   lock  ')).toEqual(['lock']);
    expect(queryWords('Café crème')).toEqual(['cafe', 'creme']);
    expect(queryWords('')).toEqual([]);
  });
});

describe('wordScore', () => {
  it('scores substring matches as 3', () => {
    expect(wordScore('lock', 'lock')).toBe(3);
    expect(wordScore('lock', 'unlocked')).toBe(3);
    expect(wordScore('migr', 'migration')).toBe(3);
  });

  it('requires short queries to be at start for substring', () => {
    expect(wordScore('ci', 'cicd')).toBe(3);
    expect(wordScore('ci', 'pci')).toBe(0);
  });

  it('scores one-typo matches as 2', () => {
    expect(wordScore('migratoin', 'migration')).toBe(2);
    expect(wordScore('migratoin', 'migrations')).toBe(2);
    expect(wordScore('tmeout', 'timeout')).toBe(2);
    expect(wordScore('flky', 'flaky')).toBe(2);
    expect(wordScore('mign', 'migration')).toBe(2); // OSA distance 1 to 'migr' (first 4 letters)
  });

  it('scores dropped-letter subsequence matches as 1', () => {
    expect(wordScore('mgrtion', 'migration')).toBe(1); // subsequence, 7 >= 0.6*9, OSA distance 2
  });

  it('returns 0 for no match', () => {
    expect(wordScore('mgrtn', 'migration')).toBe(0); // under 0.6 ratio
    expect(wordScore('test', 'kubernetes')).toBe(0);
  });
});

/** The DP optimal string alignment distance wordScore used before withinOneEdit: the reference it must agree with. */
function osa(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

describe('withinOneEdit', () => {
  it('agrees with osa(a, b) <= 1 on many random word pairs, near misses included', () => {
    let seed = 42;
    const rnd = (k: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % k;
    const word = (alpha: string) => Array.from({ length: rnd(9) }, () => alpha[rnd(alpha.length)]).join('');
    // One or two random edits of a: insert, delete, substitute or swap neighbours
    const edit = (a: string, alpha: string): string => {
      const c = [...a], i = rnd(c.length + 1), op = rnd(4);
      if (op === 0) c.splice(i, 0, alpha[rnd(alpha.length)]);
      else if (op === 1) c.splice(i, 1);
      else if (op === 2 && i < c.length) c[i] = alpha[rnd(alpha.length)];
      else if (i + 1 < c.length) [c[i], c[i + 1]] = [c[i + 1], c[i]];
      return c.join('');
    };
    let near = 0;
    for (let n = 0; n < 60_000; n++) {
      const alpha = n % 3 ? 'abc' : 'abcdefghijklmnopqrstuvwxyzé';
      const a = word(alpha);
      const b = n % 4 === 0 ? word(alpha) : n % 4 === 1 ? edit(edit(a, alpha), alpha) : edit(a, alpha);
      const want = osa(a, b) <= 1;
      if (want) near++;
      expect(withinOneEdit(a, b), `${a} / ${b}`).toBe(want);
      const n2 = rnd(b.length + 1); // b's first n2 letters only, as wordScore checks a longer word's start
      expect(withinOneEdit(a, b, n2), `${a} / ${b} to ${n2}`).toBe(osa(a, b.slice(0, n2)) <= 1);
    }
    expect(near).toBeGreaterThan(10_000); // the pairs exercise the true side, not only the false one
  });

  it('takes each one-edit kind and nothing wider', () => {
    expect(withinOneEdit('lock', 'lock')).toBe(true);
    expect(withinOneEdit('lock', 'lick')).toBe(true); // substitution
    expect(withinOneEdit('lock', 'locks')).toBe(true); // insertion
    expect(withinOneEdit('lock', 'lok')).toBe(true); // deletion
    expect(withinOneEdit('lock', 'lcok')).toBe(true); // adjacent swap
    expect(withinOneEdit('lock', 'clok')).toBe(false);
    expect(withinOneEdit('lock', 'lo')).toBe(false);
    expect(withinOneEdit('', 'a')).toBe(true);
  });
});

describe('matchText', () => {
  it('matches all words in any order', () => {
    const result = matchText(['lock', 'migration'], 'the migration lock');
    expect(result).not.toBeNull();
    expect(result!.score).toBeGreaterThan(0);
    expect(result!.ranges.length).toBeGreaterThan(0);
  });

  it('returns null if any word does not match', () => {
    const result = matchText(['migration', 'zebra'], 'the migration lock');
    expect(result).toBeNull();
  });

  it('marks accented text correctly', () => {
    const result = matchText(['cafe'], 'Café crème');
    expect(result).not.toBeNull();
    // Ranges should cover "Café"
    expect(result!.ranges[0][0]).toBe(0);
    expect(result!.ranges[0][1]).toBeGreaterThan(3); // "Café" has combining marks
  });

  it('orders scores: substring > typo > dropped', () => {
    const substring = matchText(['lock'], 'the lock is here')!;
    const typo = matchText(['locke'], 'the lock is here')!; // OSA distance 1
    const dropped = matchText(['mgrtion'], 'the migration is here')!; // subsequence

    expect(substring.score).toBeGreaterThan(typo.score);
    expect(typo.score).toBeGreaterThan(dropped.score);
  });

  it('agrees with the regex-split reference on many random texts, unicode and long ones included', () => {
    const { texts, queries } = randomCases();
    for (const text of texts) for (const q of queries) expect(matchText(q, text)).toEqual(referenceMatchText(q, text));
  });
});

/** matchText as it was before the long-message work (a regex split, every word scored): the reference it must agree with. */
function referenceMatchText(words: string[], text: string): { score: number; ranges: [number, number][] } | null {
  if (!words.length) return null;
  const textWords = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const norms = textWords.map((m) => normalize(m[0]));
  let total = 0;
  const all: [number, number][] = [];
  for (const q of words) {
    let best = 0;
    norms.forEach((nw, i) => {
      const score = wordScore(q, nw);
      if (!score) return;
      const start = textWords[i].index!, raw = textWords[i][0];
      const k = nw.indexOf(q);
      all.push(score === 3 && nw.length === raw.length ? [start + k, start + k + q.length] : [start, start + raw.length]);
      best = Math.max(best, score);
    });
    if (!best) return null;
    total += best;
  }
  all.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of all) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return { score: total, ranges: merged };
}

/** Random texts (ASCII, accents, combining marks, CJK, emoji, İ, the Kelvin sign; short and ~1500 words) and query word lists. */
function randomCases() {
  let seed = 7;
  const rnd = (k: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % k;
  const vocab = ['migration', 'Migrations', 'lock', 'unlocked', 'timeout', 'tmeout', 'deploy', 'café', 'Café', 'crème', 'naïve',
    'straße', 'İstanbul', 'Kelvin', 'ci', 'pci', 'cicd', 'x2', '42', '東京', 'test_case', 'mgrtion', 'migratoin', 'a', 'the'];
  const seps = [' ', ' ', ' ', ', ', '. ', '\n', ' — ', ' → ', '-', '_', ' 🎉 ', '’'];
  const text = (n: number) => Array.from({ length: n }, () => vocab[rnd(vocab.length)] + seps[rnd(seps.length)]).join('');
  const texts = [
    '', 'lock', ...Array.from({ length: 60 }, () => text(1 + rnd(40))),
    ...Array.from({ length: 6 }, () => text(1500)),
    // ASCII-only long texts, the fast path: the words late, early, or both
    ...Array.from({ length: 6 }, (_, i) => {
      const filler = Array.from({ length: 1500 }, () => ['the', 'and', 'worker', 'thread'][rnd(4)]).join(' ');
      return [i % 2 ? 'migration lock' : '', filler, i % 3 ? 'unlocked migratoin mgrtion' : '', filler].join(' ');
    })
  ];
  const queries = [['lock'], ['migratoin'], ['migration', 'lock'], ['mgrtion'], ['cafe'], ['ci'], ['pc'], ['kelvin'], ['istanbul'],
    ['strase'], ['東京'], ['x2'], ['42', 'the'], ['tmeout', 'deploy'], ['zebra'], ['migratoin', 'lock', 'creme'], ['a']];
  return { texts, queries };
}

describe('matchSnippet', () => {
  it('gives matchText’s score and the snippet of its ranges, for every window', () => {
    const { texts, queries } = randomCases();
    for (const len of [20, 100, 600])
      for (const text of texts)
        for (const q of queries) {
          const m = referenceMatchText(q, text);
          expect(matchSnippet(q, text, len)).toEqual(m && { score: m.score, snippet: snippet(text, m.ranges, len) });
        }
  });

  it('finds and marks a match deep inside a long message, and a better one after an early typo', () => {
    const filler = 'the worker thread and '.repeat(400); // ~8800 characters
    const deep = matchSnippet(['migration'], `${filler}then the migration ran`, 600)!;
    expect(deep.snippet.before).toBe(true);
    expect(deep.snippet.ranges.map(([a, b]) => deep.snippet.text.slice(a, b))).toEqual(['migration']);
    // An early typo scores 2, but the exact word later makes it 3 (and the snippet still starts at the typo).
    const later = matchSnippet(['migration'], `a migratoin here ${filler} migration`, 600)!;
    expect(later.score).toBe(3);
    expect(later.snippet.text.startsWith('a migratoin')).toBe(true);
  });
});

describe('snippet', () => {
  it('returns full text if under length limit', () => {
    const result = snippet('short text', [[0, 5]], 100);
    expect(result.text).toBe('short text');
    expect(result.before).toBe(false);
    expect(result.after).toBe(false);
  });

  it('creates window starting before first range at word boundary', () => {
    const longText = 'a '.repeat(500) + 'match here ' + 'b '.repeat(500);
    const matchPos = longText.indexOf('match');
    const result = snippet(longText, [[matchPos, matchPos + 5]], 100);

    expect(result.before).toBe(true);
    expect(result.after).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(100);
    expect(result.text).toContain('match');
  });

  it('rebases ranges to window coordinates', () => {
    const longText = 'a '.repeat(100) + 'match here';
    const matchPos = longText.indexOf('match');
    const result = snippet(longText, [[matchPos, matchPos + 5]], 100);

    // Ranges should point to same characters in the windowed text
    expect(result.text.substring(result.ranges[0][0], result.ranges[0][1])).toBe('match');
  });
});

describe('parseTokens', () => {
  const machines = [
    { id: 'local', label: 'This Mac' },
    { id: 'build-box', label: 'Build Box' },
    { id: 'gpu-box', label: 'GPU Box' },
  ];

  it('extracts m: token by id', () => {
    const result = parseTokens('m:build-box test', machines);
    expect(result.query).toBe('test');
    expect(result.filters.machine).toBe('build-box');
  });

  it('maps m:mac and m:local to local', () => {
    expect(parseTokens('m:mac test', machines).filters.machine).toBe('local');
    expect(parseTokens('m:local test', machines).filters.machine).toBe('local');
  });

  it('extracts m: token by label case-insensitively', () => {
    const machines = [
      { id: 'local', label: 'This Mac' },
      { id: 'bb1', label: 'Build-Box' },
      { id: 'gpu-box', label: 'GPU Box' },
    ];
    const result = parseTokens('m:build-box test', machines); // matches 'Build-Box' label case-insensitively
    expect(result.filters.machine).toBe('bb1');
  });

  it('extracts in: token', () => {
    expect(parseTokens('in:local test', machines).filters.where).toBe('local');
    expect(parseTokens('in:remote test', machines).filters.where).toBe('remote');
  });

  it('extracts since: token', () => {
    expect(parseTokens('since:today test', machines).filters.since).toBe('today');
    expect(parseTokens('since:7d test', machines).filters.since).toBe('7d');
    expect(parseTokens('since:30d test', machines).filters.since).toBe('30d');
  });

  it('extracts kind: tokens', () => {
    const msg = parseTokens('kind:msg test', machines);
    expect(msg.filters.messages).toBe(true);
    expect(msg.filters.transcripts).toBe(false);

    const tx = parseTokens('kind:tx test', machines);
    expect(tx.filters.messages).toBe(false);
    expect(tx.filters.transcripts).toBe(true);

    const tool = parseTokens('kind:tool test', machines);
    expect(tool.filters.transcripts).toBe(true);
    expect(tool.filters.toolOutput).toBe(true);
  });

  it('extracts is:removed token', () => {
    const result = parseTokens('is:removed test', machines);
    expect(result.filters.removed).toBe(true);
  });

  it('strips leading % and processes tokens', () => {
    const result = parseTokens('% flaky since:7d', machines);
    expect(result.query).toBe('flaky');
    expect(result.filters.since).toBe('7d');
  });

  it('leaves unknown tokens in query', () => {
    const result = parseTokens('foo:bar test', machines);
    expect(result.query).toContain('foo:bar');
    expect(result.query).toContain('test');
  });
});
