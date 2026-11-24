import { describe, expect, test } from 'vitest';
import { fuzzyScore } from '../../../src/renderer/fuzzy';

describe('fuzzyScore', () => {
  test('matches letters in order, any case; null when they are not all there', () => {
    expect(fuzzyScore('rta', 'Agent: Remove This Agent')).not.toBeNull();
    expect(fuzzyScore('zz', 'Agent')).toBeNull();
    expect(fuzzyScore('tnega', 'Agent')).toBeNull(); // order matters
    expect(fuzzyScore('', 'Agent')).toBe(0);
  });

  test('word starts and runs of letters rank higher', () => {
    const remove = fuzzyScore('rem', 'Agent: Remove This Agent')!;
    const restore = fuzzyScore('rem', 'Agent: Restore From Trash')!;
    expect(remove).toBeGreaterThan(restore);
    expect(fuzzyScore('sb', 'Show Board')!).toBeGreaterThan(fuzzyScore('sb', 'Ashbury')!);
  });

  test('finds the better placement, not only the first', () => {
    // greedy would take the r in "Agent" ... there is none; the r in "from" before "Restore" must not win
    expect(fuzzyScore('re', 'from Restore')!).toBeGreaterThan(fuzzyScore('re', 'fromxe')!);
  });
});
