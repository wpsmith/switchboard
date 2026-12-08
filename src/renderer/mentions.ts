// The composer typeahead's rules (spec: composer typeahead), without the DOM: what's being typed, what matches it,
// and what picking one puts in the box.
import type { Mention } from '../shared/mentions';
import { fuzzyScore } from './fuzzy';

export interface Trigger {
  char: '@' | '/';
  /** Where the `@` or `/` is in the text. */
  start: number;
  /** What's typed after it, up to the caret. */
  query: string;
}

/**
 * The `@` or `/` word the caret is at the end of, or null. As in Claude Code, it starts the message or follows
 * whitespace (so an email address or a path isn't one), and holds only name characters.
 */
export function triggerAt(text: string, caret: number): Trigger | null {
  const before = text.slice(0, caret);
  const m = /(?:^|\s)([@/])([\w.:-]*)$/.exec(before);
  if (!m) return null;
  return { char: m[1] as '@' | '/', start: caret - m[2]!.length - 1, query: m[2]! };
}

/** The names `char` offers: agents for `@`, skills and commands for `/`. */
export const offered = (char: Trigger['char'], all: Mention[]): Mention[] =>
  all.filter((m) => (char === '@' ? m.kind === 'agent' : m.kind !== 'agent'));

/** The names offered for `t`, filtered by what's typed; `@agent-` typed by hand counts as just `@`. */
export const matching = (all: Mention[], t: Trigger): Mention[] =>
  filterMentions(offered(t.char, all), t.char === '@' ? t.query.replace(/^agent-/, '') : t.query);

/**
 * The names matching `query`: those starting with it first (a plugin's also by the part after its `plugin:`),
 * shortest then A to Z, then fuzzy matches, best first. No query: all of them, A to Z.
 */
export function filterMentions(list: Mention[], query: string): Mention[] {
  const q = query.toLowerCase();
  if (!q) return [...list].sort((a, b) => a.name.localeCompare(b.name));
  const prefix: Mention[] = [], fuzzy: { m: Mention; score: number }[] = [];
  for (const m of list) {
    const n = m.name.toLowerCase();
    if (n.startsWith(q) || n.slice(n.lastIndexOf(':') + 1).startsWith(q)) prefix.push(m);
    else {
      const score = fuzzyScore(q, m.name);
      if (score !== null) fuzzy.push({ m, score });
    }
  }
  prefix.sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
  fuzzy.sort((a, b) => b.score - a.score || a.m.name.localeCompare(b.m.name));
  return [...prefix, ...fuzzy.map((x) => x.m)];
}

/** What picking `m` types: `@agent-<name>` (Claude Code's typed mention form) or `/<name>`, then a space. */
export const mentionText = (m: Mention): string => (m.kind === 'agent' ? `@agent-${m.name} ` : `/${m.name} `);

/** The text with the trigger's word swapped for `m`, and where the caret goes (after it). */
export function accept(text: string, caret: number, t: Trigger, m: Mention): { text: string; caret: number } {
  const ins = mentionText(m), rest = text.slice(caret).replace(/^ /, ''); // one space between, not two
  return { text: text.slice(0, t.start) + ins + rest, caret: t.start + ins.length };
}
