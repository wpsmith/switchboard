import type { SearchFilters } from './search.js';

/**
 * Normalises a string: NFKD, strips combining marks, lowercases.
 */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/**
 * Splits query into normalised, deduplicated words, dropping empties.
 */
export function queryWords(q: string): string[] {
  const words = normalize(q).match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words)];
}

/** Whether a from i equals b from j, to a's end and b's first lb letters' end. */
function sameTail(a: string, i: number, b: string, j: number, lb: number): boolean {
  if (a.length - i !== lb - j) return false;
  while (i < a.length) if (a.charCodeAt(i++) !== b.charCodeAt(j++)) return false;
  return true;
}

/**
 * Whether a and b are at most one edit apart (optimal string alignment distance ≤ 1): equal, or one substitution,
 * insertion, deletion or swap of neighbours. Only b's first lb letters count. No allocation, and it stops at the first
 * mismatch's one way out.
 */
export function withinOneEdit(a: string, b: string, lb = b.length): boolean {
  const la = a.length;
  if (la - lb > 1 || lb - la > 1) return false;
  let i = 0;
  while (i < la && i < lb && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (la > lb) return sameTail(a, i + 1, b, i, lb); // a letter deleted
  if (lb > la) return sameTail(a, i, b, i + 1, lb); // a letter inserted
  if (i === la) return true;
  return sameTail(a, i + 1, b, i + 1, lb) // a letter replaced
    || (i + 1 < la && a.charCodeAt(i) === b.charCodeAt(i + 1) && a.charCodeAt(i + 1) === b.charCodeAt(i) && sameTail(a, i + 2, b, i + 2, lb));
}

/**
 * Checks if q is a subsequence of w.
 */
function subseq(q: string, w: string): boolean {
  let i = 0;
  for (const ch of w) {
    if (ch === q[i]) i++;
  }
  return i === q.length;
}

/**
 * Scores a query word against a text word (both already normalised).
 * Returns:
 * - 3: substring match (for <3 letters, must be at start)
 * - 2: one-typo match (within one edit of w or of w's first |q| letters, q has ≥4 letters)
 * - 1: dropped letters (q ≥3 letters, same first letter, subsequence, |q| ≥ 0.6·|w|)
 * - 0: no match
 */
export function wordScore(q: string, w: string): 0 | 1 | 2 | 3 {
  const k = w.indexOf(q);
  if (k >= 0) {
    // Substring: for short queries, must be at start
    if (q.length < 3 && k > 0) return 0;
    return 3;
  }

  // One-typo: OSA distance ≤ 1
  if (q.length >= 4) {
    if (withinOneEdit(q, w)) return 2;
    // Or within one edit of w's first q.length letters (when w is longer than q)
    if (w.length > q.length && withinOneEdit(q, w, q.length)) return 2;
  }

  // Dropped letters: subsequence with ratio check
  if (q.length >= 3 && w[0] === q[0] && subseq(q, w) && q.length >= w.length * 0.6) {
    return 1;
  }

  return 0;
}

/**
 * Matches query words against text. Returns score and ranges, or null if any word doesn't match.
 */
export function matchText(
  words: string[],
  text: string
): { score: number; ranges: [number, number][] } | null {
  if (!words.length) return null;

  const textWords = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const norms = new Map<string, string>(); // and normalises each distinct one once
  const normalizedWords = textWords.map((m) => {
    let n = norms.get(m[0]);
    if (n === undefined) norms.set(m[0], (n = normalize(m[0])));
    return n;
  });

  let totalScore = 0;
  const allRanges: [number, number, number][] = [];

  for (const q of words) {
    let bestScore = 0;
    const ranges: [number, number, number][] = [];
    const scores = new Map<string, number>(); // a text repeats its words: each distinct one is scored once

    for (let i = 0; i < normalizedWords.length; i++) {
      const nw = normalizedWords[i];
      let score = scores.get(nw);
      if (score === undefined) scores.set(nw, (score = wordScore(q, nw)));
      if (score > 0) {
        const match = textWords[i];
        const start = match.index!;
        const end = start + match[0].length;

        // For substring matches, try to mark just the matched part if lengths match after normalization
        if (score === 3) {
          const k = nw.indexOf(q);
          if (k >= 0 && nw.length === match[0].length) {
            // Simple case: no combining marks
            ranges.push([start + k, start + k + q.length, score]);
          } else {
            ranges.push([start, end, score]);
          }
        } else {
          ranges.push([start, end, score]);
        }

        if (score > bestScore) bestScore = score;
      }
    }

    if (bestScore === 0) return null;
    totalScore += bestScore;
    allRanges.push(...ranges);
  }

  // Merge overlapping ranges
  allRanges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of allRanges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  return { score: totalScore, ranges: merged };
}

/**
 * Creates a snippet window around ranges, up to len characters.
 * Starts up to 45 chars before first range, at a word boundary.
 * Returns windowed text with rebased ranges and before/after flags.
 */
export function snippet(
  text: string,
  ranges: [number, number][],
  len: number
): { text: string; ranges: [number, number][]; before: boolean; after: boolean } {
  if (text.length <= len || !ranges.length) {
    return { text, ranges, before: false, after: false };
  }

  let start = Math.max(0, ranges[0][0] - 45);
  if (start > 0) {
    const sp = text.indexOf(' ', start);
    if (sp >= 0 && sp < ranges[0][0]) {
      start = sp + 1;
    }
  }

  const end = Math.min(text.length, start + len);
  const windowed = text.slice(start, end);

  const rebasedRanges: [number, number][] = ranges
    .map(([a, b]) => [Math.max(0, a - start), Math.min(end - start, b - start)] as [number, number])
    .filter(([a, b]) => a < b && b > 0 && a < windowed.length);

  return {
    text: windowed,
    ranges: rebasedRanges,
    before: start > 0,
    after: end < text.length,
  };
}

/**
 * Parses filter tokens from query string.
 * Tokens: m:, in:, since:, kind:, is:
 * Leading % is stripped. Unknown tokens stay in query.
 */
export function parseTokens(
  raw: string,
  machines: { id: string; label: string }[]
): { query: string; filters: Partial<SearchFilters> } {
  const filters: Partial<SearchFilters> = {};

  // Strip leading %
  let text = raw.replace(/^%\s*/, '');

  // Parse each token type
  text = text.replace(/\b(m|in|since|kind|is):(\S+)/g, (match, key, value) => {
    if (key === 'm') {
      if (value === 'mac' || value === 'local') {
        filters.machine = 'local';
      } else {
        // Try to match by id or label (case-insensitive)
        const machine = machines.find(
          m => m.id.toLowerCase() === value.toLowerCase() ||
               m.label.toLowerCase() === value.toLowerCase()
        );
        if (machine) {
          filters.machine = machine.id;
        } else {
          filters.machine = value;
        }
      }
      return '';
    }

    if (key === 'in') {
      if (value === 'local') filters.where = 'local';
      else if (value === 'remote') filters.where = 'remote';
      return '';
    }

    if (key === 'since') {
      if (value === 'today') filters.since = 'today';
      else if (value === '7d') filters.since = '7d';
      else if (value === '30d') filters.since = '30d';
      return '';
    }

    if (key === 'kind') {
      if (value === 'msg') {
        filters.messages = true;
        filters.transcripts = false;
      } else if (value === 'tx') {
        filters.messages = false;
        filters.transcripts = true;
      } else if (value === 'tool') {
        filters.transcripts = true;
        filters.toolOutput = true;
      }
      return '';
    }

    if (key === 'is' && value === 'removed') {
      filters.removed = true;
      return '';
    }

    return match; // Unknown token stays in query
  });

  return {
    query: text.replace(/\s+/g, ' ').trim(),
    filters,
  };
}
