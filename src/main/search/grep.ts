/** The most matching lines grep prints per file (`grep -m`). */
export const PER_FILE = 200;
/** The files one grep runs on (`xargs -n`); each batch ends with `@@done K`. */
export const BATCH_FILES = 64;
/** Longer words get no variants: the pattern grows as letters², and Linux caps one argument at 128 KB. */
export const MAX_VARIANT_LETTERS = 32;

/**
 * The grep pre-filter for one query word (search spec 5.9): an ERE alternation of the word and, for 4 letters or more,
 * every one-edit variant (each position replaced by `.`, deleted, swapped with the next, or with a `.` inserted), so
 * the worker's one-typo rule never misses a line. `word` is a `queryWords` word: letters and digits only, never ERE
 * syntax. It reaches the shell only as a positional argument.
 * ponytail: "letters dropped" beyond one letter (wordScore 1) isn't in the pre-filter, so in transcripts only the
 * one-typo rule finds it; add a subsequence pattern (`m.*g.*r…`) if that recall matters more than grep's speed.
 * Words over MAX_VARIANT_LETTERS letters match only exactly. And grep runs with LC_ALL=C, so `.` is one byte and `-i`
 * folds ASCII only: a non-ASCII word's case or typo variants can be missed (never a false hit; the worker re-checks).
 */
export function grepPattern(word: string): string {
  const c = Array.from(word);
  const alts = new Set([word]);
  if (c.length >= 4 && c.length <= MAX_VARIANT_LETTERS) {
    const join = (a: string[]) => a.join('');
    for (let i = 0; i <= c.length; i++) {
      alts.add(join([...c.slice(0, i), '.', ...c.slice(i)]));
      if (i === c.length) break;
      alts.add(join([...c.slice(0, i), '.', ...c.slice(i + 1)]));
      alts.add(join([...c.slice(0, i), ...c.slice(i + 1)]));
      if (i + 1 < c.length) alts.add(join([...c.slice(0, i), c[i + 1], c[i], ...c.slice(i + 2)]));
    }
  }
  return [...alts].join('|');
}

/**
 * The transcript search script (search spec 5.9), run as `sh -c SEARCH_SH sh <root> <pattern> <skip>`. Every value is a
 * positional argument, never script text. It prints `@@total N` (the .jsonl files under root), grep's `file:line:json`
 * hits, and `@@done K` after each batch of K files. Exit 0, 1 and 123 mean done.
 */
export const SEARCH_SH = `root=\${1:-$HOME/.claude/projects}; pat=$2; skip=$3
[ -d "$root" ] || { echo "@@total 0"; exit 0; }
echo "@@total $(find "$root" -type f -name '*.jsonl' | wc -l | tr -d ' ')"
find "$root" -type f -name '*.jsonl' -print0 | LC_ALL=C xargs -0 -n ${BATCH_FILES} sh -c 'pat=$1; skip=$2; shift 2
if [ "$skip" = 1 ]; then grep -nHEi -m ${PER_FILE} -e "$pat" -- "$@" | grep -v "\\"type\\":\\"tool_result\\""; else grep -nHEi -m ${PER_FILE} -e "$pat" -- "$@"; fi
echo "@@done $#"' sh "$pat" "$skip"`;

/** One grep hit line: `file:line:json`. Null for a marker or anything else. */
export function parseGrepLine(l: string): { file: string; line: number; json: string } | null {
  const m = /^(.*?):(\d+):(\{.*)$/.exec(l);
  return m ? { file: m[1], line: Number(m[2]), json: m[3] } : null;
}

/** `@@total N` or `@@done K`; null for anything else. */
export function parseMarker(l: string): { total: number } | { done: number } | null {
  const m = /^@@(total|done) (\d+)$/.exec(l);
  if (!m) return null;
  return m[1] === 'total' ? { total: Number(m[2]) } : { done: Number(m[2]) };
}
