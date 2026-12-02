// A message on a feed card: the thread's Markdown (lists, paragraphs, code, tables, links) and its escaping,
// folded at about 8 lines behind a fade until Show all.
import type { Ask } from '../../shared/types';
import { renderInline, renderMarkdown, stripMarkdown } from '../markdown';

/** Folds at about 8 lines (plan "Values"). */
export const isLong = (text: string): boolean => stripMarkdown(text).length > 260 || text.split('\n').length > 8;

/** An ask's message (its context, or the whole message when that is its question), folded unless `open`. */
export const askText = (text: string, open: boolean): string =>
  `<div class="ctx md${isLong(text) && !open ? ' long' : ''}">${renderMarkdown(text)}</div>`;

/**
 * An ask on any card (pinned above its thread, Home, Overview): a one-line question as the headline, or the whole
 * message when the question has several lines (a model's ask); then the context. `fold` wraps each message part;
 * the feed's folds behind Show all, the pinned card's scrolls in the pins.
 */
export const askMessage = (a: Pick<Ask, 'question' | 'context'>, fold = (text: string): string => askText(text, true)): string =>
  (a.question.includes('\n') ? fold(a.question) : `<div class="q">${renderInline(a.question)}</div>`) +
  (a.context && a.context !== a.question ? fold(a.context) : '');
