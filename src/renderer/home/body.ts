// A message on a feed card: the thread's Markdown (lists, paragraphs, code, tables, links) and its escaping,
// folded at about 8 lines behind a fade until Show all.
import { renderMarkdown, stripMarkdown } from '../markdown';

/** Folds at about 8 lines (plan "Values"). */
export const isLong = (text: string): boolean => stripMarkdown(text).length > 260 || text.split('\n').length > 8;

/** An ask's message (its context, or the whole message when that is its question), folded unless `open`. */
export const askText = (text: string, open: boolean): string =>
  `<div class="ctx md${isLong(text) && !open ? ' long' : ''}">${renderMarkdown(text)}</div>`;
