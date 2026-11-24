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

/**
 * Optimal string alignment distance (for one-typo matching).
 */
function osa(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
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
 * - 2: one-typo match (OSA distance ≤ 1, q has ≥4 letters)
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
    // Skip when length difference > 1 (OSA can't be ≤ 1)
    const prefix = w.slice(0, q.length);
    if (Math.abs(q.length - w.length) <= 1 && osa(q, w) <= 1) {
      return 2;
    }
    // Check prefix only if it's different from w (avoid duplicate OSA call)
    if (prefix !== w && osa(q, prefix) <= 1) {
      return 2;
    }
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

  const normalized = normalize(text);
  const textWords = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const normalizedWords = textWords.map(m => normalize(m[0]));

  let totalScore = 0;
  const allRanges: [number, number, number][] = [];

  for (const q of words) {
    let bestScore = 0;
    const ranges: [number, number, number][] = [];

    for (let i = 0; i < normalizedWords.length; i++) {
      const nw = normalizedWords[i];
      const score = wordScore(q, nw);
      if (score > 0) {
        const match = textWords[i];
        const start = match.index!;
        const end = start + match[0].length;

        // For substring matches, try to mark just the matched part if lengths match after normalization
        if (score === 3) {
          const k = nw.indexOf(q);
          if (k >= 0 && normalize(match[0]).length === match[0].length) {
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
