// The window's Ask for status words (spec 5.2, 5.4, 5.8), from shared/status.ts: the card's title and chip, the toasts,
// the status.prompt preview's warning. The icon, card and dialog themselves are in tests/e2e/ask-status.spec.ts.
import { describe, expect, test } from 'vitest';
import type { Session } from '../../../src/shared/types';
import { ageChip, askedLine, cantToast, cardTitle, hhmm, nothingTyped, promptWarn, sentToast } from '../../../src/shared/status';

const now = new Date(2026, 10, 25, 14, 5).getTime();
const MIN = 60_000;
const session = (o: Partial<Session> = {}): Session => ({
  id: 'docs-91', machine: 'local', name: 'docs-91', cwd: '/Users/me/Projects/demo/docs', transcriptPath: '/Users/me/.claude/projects/demo/docs.jsonl',
  pid: 1, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%1', label: 'docs:0' } as Session['target'], muted: false, lastActivity: 0, ...o
});
const update = (ts: number, asked?: number) => ({ itemId: 'u', ts, text: 'Done.', ...(asked !== undefined && { asked: { itemId: 'q', ts: asked, text: 'How is it going?' } }) });

describe('cardTitle', () => {
  test('one title per kind', () => {
    expect(cardTitle('recent')).toBe('Recent status');
    expect(cardTitle('unchanged')).toBe('Nothing has changed');
    expect(cardTitle('pending')).toBe('Waiting for its reply');
  });
});

describe('ageChip', () => {
  test('an update: when it came and how old it is', () => {
    expect(ageChip({ kind: 'recent', update: update(now - 3 * MIN), since: 0 }, now)).toBe(`From ${hhmm(now - 3 * MIN)} · 3 min old`);
    expect(ageChip({ kind: 'unchanged', update: update(now - 30_000) }, now)).toBe(`From ${hhmm(now - 30_000)} · just now`);
  });
  test('pending: when you asked', () => {
    expect(ageChip({ kind: 'pending', askedAt: now - 1 * MIN }, now)).toBe(`Asked ${hhmm(now - MIN)} · 1 min ago`);
    expect(ageChip({ kind: 'pending', askedAt: now - 10_000 }, now)).toBe(`Asked ${hhmm(now - 10_000)} · just now`);
  });
});

describe('askedLine', () => {
  test('the question and its time, or nothing when it is not known', () => {
    expect(askedLine(update(now, now - 5 * MIN))).toBe(`You asked “How is it going?” at ${hhmm(now - 5 * MIN)}`);
    expect(askedLine(update(now))).toBe('');
  });
});

describe('toasts and the card foot', () => {
  test('a send elsewhere, idle and busy', () => {
    expect(sentToast(session())).toBe('Asked docs-91 for status. The reply shows in Home, and as a panel if you are elsewhere.');
    expect(sentToast(session({ status: 'busy' }))).toBe("Asked docs-91 for status. It's busy, so it waits in Claude's queue. The reply shows in Home, and as a panel if you are elsewhere.");
  });
  test("can't ask, and nothing typed", () => {
    expect(cantToast('docs-91', 'The session has ended. Resume it to ask for status.')).toBe("Can't ask docs-91 for status. The session has ended. Resume it to ask for status.");
    expect(nothingTyped(session())).toBe('Nothing was typed into tmux pane docs:0.');
  });
});

describe('promptWarn', () => {
  test('empty or whitespace sends the default; over 400 characters, a note; else nothing', () => {
    expect(promptWarn('')).toBe('Empty: the default is sent.');
    expect(promptWarn('  \n ')).toBe('Empty: the default is sent.');
    expect(promptWarn('x'.repeat(400))).toBe('');
    expect(promptWarn('x'.repeat(401))).toBe('Long prompts work, but a short one gets a short answer.');
  });
});
