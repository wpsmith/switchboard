// The palette's and quick open's fuzzy match (spec 5.2). Hand-written: no dependencies (plan, Global Constraints).

const wordStart = (t: string, i: number): boolean =>
  i === 0 || !/[a-z0-9]/i.test(t[i - 1]!) || (/[a-z]/.test(t[i - 1]!) && /[A-Z]/.test(t[i]!));

/** The first letter at `at`, then each next letter at its first place after; the score, or null. */
function from(q: string, t: string, lower: string, at: number): number | null {
  let score = 0, prev = at - 1;
  for (const [n, ch] of [...q].entries()) {
    const i = lower.indexOf(ch, prev + 1);
    if (i < 0) return null;
    score += 1 + (wordStart(t, i) ? 8 : 0) + (n > 0 && i === prev + 1 ? 5 : 0);
    prev = i;
  }
  return score - t.length / 100; // shorter text wins a tie
}

/**
 * How well `query` matches `text`: its letters in order, any case. Null means no match; higher is better.
 * Matches at the start of a word and consecutive matches rank higher.
 * ponytail: tries each place for the first letter, then takes the rest greedily; a full DP if rankings look off.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return 0;
  const lower = text.toLowerCase();
  let best: number | null = null;
  for (let i = lower.indexOf(q[0]!); i >= 0; i = lower.indexOf(q[0]!, i + 1)) {
    const s = from(q, text, lower, i);
    if (s !== null && (best === null || s > best)) best = s;
  }
  return best;
}
