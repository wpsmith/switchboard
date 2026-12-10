// The quest log's rows (spec 5.11, R19): pure markup. No Testcontainers: pure, no external dependency.
import { afterEach, expect, test, vi } from 'vitest';
import { questsHtml, sinceText, type QuestRow } from '../../../src/renderer/cafe/quest-rows';

const T0 = new Date(2026, 11, 10, 9, 0, 30).getTime();
const MIN = 60_000;
const ROWS: QuestRow[] = [
  { askId: 'k-ml', icon: '<svg></svg>', words: 'Permission prompt', agent: '<b>x</b>', character: 'Priya', firstLine: 'Run npm install?', since: T0 - 45 * MIN, blocked: false, hasCharacter: true },
  { askId: 'k-docs', icon: '<svg></svg>', words: 'Asked and carried on', agent: 'docs-91', character: 'Kiri "K"', firstLine: 'Commit <now>?', since: T0 - 2 * MIN, blocked: false, hasCharacter: false }
];
/** Blanks every [data-since] clock's text. */
const stripClocks = (html: string) => html.replace(/(<span[^>]*\bdata-since="\d+"[^>]*>)[^<]*</g, '$1<');

afterEach(() => void vi.useRealTimers());

test('questsHtml escapes names and is stable for the same rows and minute', () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const a = questsHtml(ROWS, '');
  vi.setSystemTime(T0 + 20_000); // the same minute
  expect(questsHtml(ROWS, '')).toBe(a);
  expect(a).not.toContain('<b>x</b>');
  expect(a).toContain('&lt;b&gt;x&lt;/b&gt;');
  expect(a).toContain('Kiri &quot;K&quot;');
  expect(a).toContain('Commit &lt;now&gt;?');
  // one button per quest, in the order given, each with its clock
  expect([...a.matchAll(/data-quest="([^"]+)"/g)].map((m) => m[1])).toEqual(['k-ml', 'k-docs']);
  expect([...a.matchAll(/data-since="(\d+)">([^<]*)</g)].map((m) => [Number(m[1]), m[2]])).toEqual([[T0 - 45 * MIN, '45m'], [T0 - 2 * MIN, '2m']]);
});

test('a minute later only the [data-since] clock text changes (R19)', () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  const a = questsHtml(ROWS, '');
  vi.setSystemTime(T0 + 60_000);
  const b = questsHtml(ROWS, '');
  expect(b).not.toBe(a);
  expect(stripClocks(b)).toBe(stripClocks(a));
  expect(b).toContain('>46m<');
  expect(b).toContain('>3m<');
});

test('a blocked quest says Blocked', () => {
  expect(questsHtml(ROWS, '')).not.toContain('Blocked');
  expect(questsHtml([{ ...ROWS[0]!, blocked: true }], '')).toContain('Blocked · Permission prompt: Run npm install?');
  // the kind words already say it for a blocked text ask: not twice
  expect(questsHtml([{ ...ROWS[0]!, blocked: true, words: 'Blocked on you' }], '')).toContain('Blocked on you: Run npm install?');
  expect(questsHtml([{ ...ROWS[0]!, blocked: true, words: 'Blocked on you' }], '')).not.toContain('Blocked · Blocked');
});

test('went-ahead rows are marked ahead, the toggle is in the header, and an empty log says so', () => {
  const html = questsHtml(ROWS, '<span class="sortseg"></span>');
  expect([...html.matchAll(/<li class="([^"]*)">/g)].map((m) => m[1])).toEqual(['ahead', 'ahead']);
  expect(questsHtml([{ ...ROWS[0]!, blocked: true }], '')).toContain('<li class="">');
  expect(html).toContain('<h3>Quests <span>· 2 open</span></h3><span class="sortseg"></span>');
  expect(questsHtml([], '')).toContain('<p class="none">Nothing waiting on you. Enjoy your coffee.</p>');
  // an agent past the 25 has no character: its quest opens its thread, and says so
  expect(html).toContain('data-quest="k-docs" title="Opens its thread"');
  expect(html).not.toContain('data-quest="k-ml" title');
});

test('sinceText is Home’s waiting-clock text', () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  expect([sinceText(T0 - 20_000), sinceText(T0 - 5 * MIN), sinceText(T0 - 65 * MIN)]).toEqual(['now', '5m', '1h 5m']);
});
