import { describe, it, expect } from 'vitest';
import { normalize, queryWords, wordScore, matchText, snippet, parseTokens } from '../../../src/shared/search-match.js';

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
