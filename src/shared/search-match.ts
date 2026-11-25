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

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Whether the code point c is in [\p{L}\p{N}]: ASCII by range, the rest by the regex. */
const isWordChar = (c: number) =>
  c < 128 ? (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) : WORD_CHAR.test(String.fromCodePoint(c));

/**
 * Whether no word of text can hold q (a 3), for a q of 4 letters or more (the only ones a 2 is possible for). Only an
 * all-ASCII text (in its letters and digits) can say so, as lowering it is normalising it: q just isn't in it. `lower`
 * is that lowered text, or null when the text isn't all ASCII.
 */
const no3 = (q: string, lower: string | null) => lower !== null && !lower.includes(q);

/** text lowered, when that is its normal form (its letters and digits are all ASCII); else null. */
function asciiLower(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return null;
  for (const m of text.matchAll(/[^\x00-\x7f]+/g)) if (WORD_CHAR.test(m[0])) return null;
  return lower;
}

/**
 * matchText's rule over text's words, in order. With a finite `window` it stops at the first word starting `window`
 * characters past the first mark's word once no query word's best can rise (a 3, or a 2 where `no3` says no 3 exists):
 * the score is then exact, and the ranges are all a `window`-character snippet shows (search spec 5.11: long messages).
 * ponytail: a row whose best words sit at its end, or a typo query over a text with non-ASCII letters, still scans it
 * whole (~1.4x faster than the regex split, not the early stop's 5-20x); bound the scan to a prefix if that ever bites.
 */
function scan(words: string[], text: string, window: number): { score: number; ranges: [number, number][] } | null {
  if (!words.length) return null;

  const best = new Array<number>(words.length).fill(0);
  // A text repeats its words: each distinct one is normalised and scored once (its score for every query word).
  const scored = new Map<string, { nw: string; scores: number[] } | null>();
  const allRanges: [number, number][] = [];
  let stopAt = Infinity;
  let lower: string | null | undefined;
  const capped: boolean[] = []; // a query word's best is 2 and no 3 exists
  const settled = () => best.every((b, w) => b === 3 || (b === 2 && (capped[w] ??= no3(words[w], (lower ??= asciiLower(text))))));

  // Words are runs of [\p{L}\p{N}]; the step past the end closes the last one.
  for (let i = 0, c = 0, from = -1; i <= text.length; i += c > 0xffff ? 2 : 1) {
    c = i < text.length ? text.codePointAt(i)! : 0;
    if (isWordChar(c)) {
      if (from < 0) from = i;
      continue;
    }
    if (from < 0) continue;
    const start = from, end = i;
    from = -1;
    if (start >= stopAt && settled()) break;
    const raw = text.slice(start, end);
    let s = scored.get(raw);
    if (s === undefined) {
      const nw = normalize(raw);
      const scores = words.map((q) => wordScore(q, nw));
      scored.set(raw, (s = scores.some((x) => x > 0) ? { nw, scores } : null));
    }
    if (!s) continue;
    if (!allRanges.length) stopAt = end + window;
    for (let w = 0; w < words.length; w++) {
      const score = s.scores[w];
      if (!score) continue;
      if (score > best[w]) best[w] = score;
      // A substring hit marks just the matched part when the word normalises to the same length (no combining marks)
      const k = score === 3 && s.nw.length === end - start ? s.nw.indexOf(words[w]) : -1;
      allRanges.push(k >= 0 ? [start + k, start + k + words[w].length] : [start, end]);
    }
  }

  let totalScore = 0;
  for (const x of best) {
    if (!x) return null;
    totalScore += x;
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
 * Matches query words against text. Returns score and ranges, or null if any word doesn't match.
 */
export function matchText(words: string[], text: string): { score: number; ranges: [number, number][] } | null {
  return scan(words, text, Infinity);
}

/**
 * `matchText` then `snippet(text, ranges, len)`, the same score and snippet, without marking words past the snippet:
 * a long text is scanned only until every word's best is known and the window is covered.
 */
export function matchSnippet(
  words: string[],
  text: string,
  len: number
): { score: number; snippet: ReturnType<typeof snippet> } | null {
  const m = scan(words, text, text.length <= len ? Infinity : len);
  return m && { score: m.score, snippet: snippet(text, m.ranges, len) };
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
