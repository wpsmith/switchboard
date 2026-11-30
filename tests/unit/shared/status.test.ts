import { describe, test, expect } from 'vitest';
import type { Session, Machine, Ask, MachineState, ReplyTarget } from '../../../src/shared/types';
import {
  DEFAULT_STATUS_PROMPT,
  promptToSend,
  blockedWhy,
  statusChoice,
  askTip,
  whyLine,
  moreLine,
  freshNote,
  statusReceipt,
  menuSub,
  hhmm,
  queuedAsk,
  cardTitle,
  cardAge,
  showsLine,
  pendingRow,
  pendingHeading,
  type StatusFacts,
  type StatusChoice,
} from '../../../src/shared/status';

const now = new Date(2026, 10, 25, 14, 5).getTime();

const makeSession = (overrides: Partial<Session> = {}): Session => ({
  id: 'sw-build',
  machine: 'local',
  name: 'build-task',
  cwd: '/work',
  transcriptPath: '/work/.claude/transcript',
  pid: 1234,
  status: 'busy',
  target: { kind: 'tmux', machine: 'local', pane: '%10', label: 'sw-build:0' },
  muted: false,
  lastActivity: now - 60_000,
  ...overrides,
});

const makeMachine = (state: MachineState = 'connected'): Machine => ({
  id: 'local',
  label: 'This Mac',
  state,
  since: now - 300_000,
  enabled: true,
});

const makeAsk = (kind: Ask['kind'], state: Ask['state'] = 'open'): Ask => ({
  id: 'ask-1',
  sessionId: 'sw-build',
  machine: 'local',
  kind,
  itemId: 'item-1',
  question: 'Allow this?',
  context: '',
  options: ['Yes', 'No'],
  blocked: false,
  since: now - 30_000,
  state,
  answerItemId: null,
  closedAt: null,
});

describe('promptToSend', () => {
  test('returns default for empty string', () => {
    expect(promptToSend('')).toBe(DEFAULT_STATUS_PROMPT);
  });

  test('returns default for whitespace only', () => {
    expect(promptToSend('  ')).toBe(DEFAULT_STATUS_PROMPT);
    expect(promptToSend('\n\t  ')).toBe(DEFAULT_STATUS_PROMPT);
  });

  test('returns trimmed custom prompt', () => {
    expect(promptToSend('  custom prompt  ')).toBe('custom prompt');
  });
});

describe('blockedWhy', () => {
  test('ended session blocks first', () => {
    const s = makeSession({ status: 'ended', target: { kind: 'none' }, pid: null });
    const m = makeMachine('signed-out');
    const asks = [makeAsk('permission')];
    expect(blockedWhy(s, m, asks)).toBe('The session has ended. Resume it to ask for status.');
  });

  test('machine signed-out blocks second', () => {
    const s = makeSession();
    const m = makeMachine('signed-out');
    const asks = [makeAsk('permission')];
    expect(blockedWhy(s, m, asks)).toBe('This Mac is signed out. Sign in to AWS to reach this agent.');
  });

  test('machine unreachable blocks second', () => {
    const s = makeSession({ machine: 'cutlass' });
    const m = { ...makeMachine('unreachable'), id: 'cutlass', label: 'cutlass' };
    expect(blockedWhy(s, m, [])).toBe('cutlass is unreachable.');
  });

  test('machine connecting blocks second', () => {
    const s = makeSession({ machine: 'cutlass' });
    const m = { ...makeMachine('connecting'), id: 'cutlass', label: 'cutlass' };
    expect(blockedWhy(s, m, [])).toBe('cutlass is connecting.');
  });

  test('no target blocks third', () => {
    const s = makeSession({ target: { kind: 'none' } });
    const m = makeMachine();
    const asks = [makeAsk('permission')];
    expect(blockedWhy(s, m, asks)).toBe("It isn't in tmux or herdr, so Switchboard can read it but can't type into it.");
  });

  test('permission prompt blocks fourth', () => {
    const s = makeSession();
    const m = makeMachine();
    const asks = [makeAsk('permission')];
    expect(blockedWhy(s, m, asks)).toBe("It's showing a permission prompt. Answer that first: free text is never typed into a menu.");
  });

  test('trust prompt blocks fourth', () => {
    const s = makeSession();
    const m = makeMachine();
    const asks = [makeAsk('trust')];
    expect(blockedWhy(s, m, asks)).toBe("It's showing a trust prompt. Answer that first: free text is never typed into a menu.");
  });

  test('question-prompt blocks fourth', () => {
    const s = makeSession();
    const m = makeMachine();
    const asks = [makeAsk('question-prompt')];
    expect(blockedWhy(s, m, asks)).toBe("It's showing a question prompt. Answer that first: free text is never typed into a menu.");
  });

  test('text ask does not block', () => {
    const s = makeSession();
    const m = makeMachine();
    const asks = [makeAsk('text')];
    expect(blockedWhy(s, m, asks)).toBeNull();
  });

  test('closed ask does not block', () => {
    const s = makeSession();
    const m = makeMachine();
    const asks = [makeAsk('permission', 'answered')];
    expect(blockedWhy(s, m, asks)).toBeNull();
  });

  test('no blocks returns null', () => {
    const s = makeSession();
    const m = makeMachine();
    expect(blockedWhy(s, m, [])).toBeNull();
  });
});

describe('statusChoice', () => {
  test('no facts returns ask', () => {
    const s = makeSession();
    const m = makeMachine();
    expect(statusChoice(undefined, s, m, now, 5)).toEqual({ kind: 'ask' });
  });

  test('no last update returns ask', () => {
    const facts: StatusFacts = { since: 0 };
    const s = makeSession();
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 5)).toEqual({ kind: 'ask' });
  });

  test('pending beats recent', () => {
    const facts: StatusFacts = {
      pending: { ts: now - 60_000 },
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it', asked: { itemId: 'i0', ts: now - 125_000, text: 'Status?' } },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 5)).toEqual({ kind: 'pending', askedAt: now - 60_000 });
  });

  test('recent beats unchanged', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 5)).toEqual({
      kind: 'recent',
      update: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
    });
  });

  test('recent at 4:59 is recent', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 4 * 60_000 - 59 * 1000, text: 'Working on it' },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 5)).toEqual({
      kind: 'recent',
      update: { itemId: 'i1', ts: now - 4 * 60_000 - 59 * 1000, text: 'Working on it' },
      since: 0,
    });
  });

  test('recent at 5:00 is not recent', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 5 * 60_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    const result = statusChoice(facts, s, m, now, 5);
    expect(result.kind).not.toBe('recent');
  });

  test('reuseWithinMin 0 never returns recent', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 60_000, text: 'Working on it' },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged requires gap unset', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      gap: { reason: 'Switchboard started at 14:01, after that update', at: now - 60_000 },
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged requires since === 0', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 1,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged requires idleAt set', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged requires busyAfter unset', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
      busyAfter: now - 50_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged requires machine connected', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine('signed-out');
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });

  test('unchanged with all conditions met', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({
      kind: 'unchanged',
      update: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
    });
  });

  test('busy agent with old update returns ask', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 10 * 60_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'busy' });
    const m = makeMachine();
    expect(statusChoice(facts, s, m, now, 0)).toEqual({ kind: 'ask' });
  });
});

describe('hhmm', () => {
  test('formats time as 24-hour HH:MM', () => {
    const ts = new Date(2026, 10, 25, 14, 5).getTime();
    expect(hhmm(ts)).toMatch(/14:05/);
  });
});

describe('askTip', () => {
  test('disabled state for ended session', () => {
    const s = makeSession({ status: 'ended', pid: null });
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], undefined, now, 5);
    expect(line1).toBe("Can't ask build-task for status");
    expect(line2).toBe('The session has ended. Resume it to ask for status.');
  });

  test('pending state', () => {
    const facts: StatusFacts = {
      pending: { ts: now - 60_000 },
      since: 0,
    };
    const s = makeSession({ status: 'busy' });
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], facts, now, 5);
    expect(line1).toBe('Asked build-task at 14:04 (1 min ago); no reply yet');
    expect(line2).toBe("It's busy, so your message is still in Claude's queue. Click to see it, or ask anyway.");
  });

  test('pending state idle', () => {
    const facts: StatusFacts = {
      pending: { ts: now - 60_000 },
      since: 0,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], facts, now, 5);
    expect(line1).toBe('Asked build-task at 14:04 (1 min ago); no reply yet');
    expect(line2).toBe('Click to see it, or ask anyway.');
  });

  test('recent state', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 3 * 60_000, text: 'Working on it' },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], facts, now, 5);
    expect(line1).toBe('Showing the update from 14:02 (3 min ago)');
    expect(line2).toBe('Click to read it. Ask anyway from there.');
  });

  test('unchanged state', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working on it' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], facts, now, 0);
    expect(line1).toBe('Showing the update from 14:03: nothing has changed since');
    expect(line2).toBe('Click to read it. Ask anyway from there.');
  });

  test('ready state local busy', () => {
    const s = makeSession({ status: 'busy' });
    const m = makeMachine();
    const [line1, line2] = askTip(s, m, [], undefined, now, 5);
    expect(line1).toBe('Ask build-task for status (⇧⌘U)');
    expect(line2).toBe("Types your status prompt into tmux pane sw-build:0. It's busy, so it waits in Claude's queue.");
  });

  test('ready state remote idle', () => {
    const s = makeSession({ status: 'idle', machine: 'cutlass', target: { kind: 'tmux', machine: 'cutlass', pane: '%5', label: 'sw-build:0' } });
    const m = { ...makeMachine(), id: 'cutlass', label: 'cutlass' };
    const [line1, line2] = askTip(s, m, [], undefined, now, 5);
    expect(line1).toBe('Ask build-task for status (⇧⌘U)');
    expect(line2).toBe('Types your status prompt into tmux pane sw-build:0, over SSH.');
  });
});

describe('whyLine', () => {
  test('recent status', () => {
    const c: StatusChoice = { kind: 'recent', update: { itemId: 'i1', ts: now - 3 * 60_000, text: 'Working' }, since: 0 };
    expect(whyLine('build-task', c, now)).toBe('Showing the status from 14:02, which you got 3 minutes ago.');
  });

  test('recent less than a minute', () => {
    const c: StatusChoice = { kind: 'recent', update: { itemId: 'i1', ts: now - 30_000, text: 'Working' }, since: 0 };
    expect(whyLine('build-task', c, now)).toBe('Showing the status from 14:04, which you got less than a minute ago.');
  });

  test('unchanged status', () => {
    const c: StatusChoice = { kind: 'unchanged', update: { itemId: 'i1', ts: now - 120_000, text: 'Working' } };
    expect(whyLine('build-task', c, now)).toBe("Showing the status from 14:03: build-task hasn't done anything since then (no new messages or tool calls).");
  });

  test('pending status', () => {
    const c: StatusChoice = { kind: 'pending', askedAt: now - 60_000 };
    expect(whyLine('build-task', c, now)).toBe("Asked at 14:04, 1 minute ago; build-task hasn't replied yet.");
  });
});

describe('moreLine', () => {
  test('recent with no new lines', () => {
    const c: StatusChoice = { kind: 'recent', update: { itemId: 'i1', ts: now - 3 * 60_000, text: 'Working' }, since: 0 };
    expect(moreLine('build-task', c, now, 5, false)).toBe('Updates under 5 minutes old are shown instead of asking again.');
  });

  test('recent with new lines', () => {
    const c: StatusChoice = { kind: 'recent', update: { itemId: 'i1', ts: now - 3 * 60_000, text: 'Working' }, since: 2 };
    expect(moreLine('build-task', c, now, 5, false)).toBe('Updates under 5 minutes old are shown instead of asking again. It has kept working since: 2 new transcript lines.');
  });

  test('unchanged status', () => {
    const c: StatusChoice = { kind: 'unchanged', update: { itemId: 'i1', ts: now - 120_000, text: 'Working' } };
    expect(moreLine('build-task', c, now, 5, false)).toBe('Read its transcript up to 14:05 · no new lines since 14:03 · idle the whole time.');
  });

  test('pending busy', () => {
    const c: StatusChoice = { kind: 'pending', askedAt: now - 60_000 };
    expect(moreLine('build-task', c, now, 5, true)).toBe("It's busy, so your message is still in Claude's queue. Ask anyway types a second copy.");
  });

  test('pending idle', () => {
    const c: StatusChoice = { kind: 'pending', askedAt: now - 60_000 };
    expect(moreLine('build-task', c, now, 5, false)).toBe('Ask anyway types a second copy.');
  });
});

describe('freshNote', () => {
  test('no facts returns empty string', () => {
    expect(freshNote('build-task', undefined)).toBe('');
  });

  test('no gap returns empty string', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working' },
      since: 0,
    };
    expect(freshNote('build-task', facts)).toBe('');
  });

  test('with gap returns note', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working' },
      since: 0,
      gap: { reason: 'Switchboard started at 14:01, after that update', at: now - 60_000 },
    };
    expect(freshNote('build-task', facts)).toBe(" Asked fresh: Switchboard started at 14:01, after that update, so Switchboard can't be sure build-task did nothing since 14:03.");
  });
});

describe('statusReceipt', () => {
  test('local busy with fresh note', () => {
    const result = statusReceipt({
      at: now,
      target: 'tmux pane sw-build:0',
      remote: false,
      busy: true,
      fresh: true,
      note: ' Asked fresh: gap reason, so Switchboard can\'t be sure build-task did nothing since 14:03.',
    });
    expect(result).toBe("Asked for status at 14:05 (Ask anyway). Typed into tmux pane sw-build:0. It's busy, so the message waits in Claude's queue until it finishes the current step. Asked fresh: gap reason, so Switchboard can't be sure build-task did nothing since 14:03.");
  });

  test('remote idle no note', () => {
    const result = statusReceipt({
      at: now,
      target: 'tmux pane sw-build:0',
      remote: true,
      busy: false,
      fresh: false,
      note: '',
    });
    expect(result).toBe('Asked for status at 14:05. Typed into tmux pane sw-build:0, over SSH.');
  });
});

describe('menuSub', () => {
  test('blocked returns reason', () => {
    const s = makeSession({ status: 'ended', pid: null });
    const m = makeMachine();
    expect(menuSub(s, m, [], undefined, now, 5)).toBe('The session has ended. Resume it to ask for status.');
  });

  test('pending returns sublabel', () => {
    const facts: StatusFacts = {
      pending: { ts: now - 60_000 },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    expect(menuSub(s, m, [], facts, now, 5)).toBe('Asked 1 min ago; no reply yet. Shows that'); // spec 5.5's short form
    expect(menuSub(s, m, [], { pending: { ts: now - 20_000 }, since: 0 }, now, 5)).toBe('Asked just now; no reply yet. Shows that');
  });

  test('recent returns sublabel', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 3 * 60_000, text: 'Working' },
      since: 0,
    };
    const s = makeSession();
    const m = makeMachine();
    expect(menuSub(s, m, [], facts, now, 5)).toBe('Shows the status from 14:02 (3 min old)');
  });

  test('unchanged returns sublabel', () => {
    const facts: StatusFacts = {
      last: { itemId: 'i1', ts: now - 120_000, text: 'Working' },
      since: 0,
      idleAt: now - 100_000,
    };
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(menuSub(s, m, [], facts, now, 0)).toBe('Shows the status from 14:03: nothing since');
  });

  test('ready busy returns sublabel', () => {
    const s = makeSession({ status: 'busy' });
    const m = makeMachine();
    expect(menuSub(s, m, [], undefined, now, 5)).toBe("Busy: it waits in Claude's queue");
  });

  test('ready idle returns empty', () => {
    const s = makeSession({ status: 'idle' });
    const m = makeMachine();
    expect(menuSub(s, m, [], undefined, now, 5)).toBe('');
  });
});

// W2R ruling 1: a status prompt held in auto-resend's queue stays pending, and says it waits to ask.
describe('a status prompt in the resend queue', () => {
  const WAITING = "Waiting to ask — Claude's input box isn't showing (resend 2 of 3)";
  const q = { tries: 1, of: 3 };
  const facts: StatusFacts = { pending: { ts: now - 60_000 }, since: 0 };

  test('queuedAsk: the session\'s waiting status prompt only', () => {
    const p = { id: 'r', sessionId: 'sw-build', text: 'Status?', tries: 0, of: 1, state: 'waiting' as const, detail: '' };
    expect(queuedAsk([p], 'sw-build')).toBeUndefined(); // not a status prompt
    expect(queuedAsk([{ ...p, status: true }], 'sw-build')).toMatchObject({ id: 'r' });
    expect(queuedAsk([{ ...p, status: true, state: 'gave-up' }], 'sw-build')).toBeUndefined();
    expect(queuedAsk([{ ...p, status: true }], 'other')).toBeUndefined();
    expect(queuedAsk(undefined, 'sw-build')).toBeUndefined();
  });

  test('statusChoice: pending with the queue\'s count, even when the facts no longer say pending', () => {
    const s = makeSession({ status: 'idle' });
    expect(statusChoice(facts, s, makeMachine(), now, 5, q)).toEqual({ kind: 'pending', askedAt: now - 60_000, queued: q });
    expect(statusChoice({ since: 0 }, s, makeMachine(), now, 5, q)).toEqual({ kind: 'pending', askedAt: now, queued: q });
  });

  test('the tooltip, the card\'s title, why and more lines, and the menu line', () => {
    const s = makeSession({ status: 'busy' });
    const c = statusChoice(facts, s, makeMachine(), now, 5, q);
    expect(askTip(s, makeMachine(), [], facts, now, 5, q)).toEqual([WAITING, 'Click to see it. Ask anyway adds no second copy.']);
    expect(cardTitle('pending', true)).toBe('Waiting to ask');
    expect(whyLine('build-task', c, now)).toBe(WAITING);
    expect(moreLine('build-task', c, now, 5, true)).toBe("Asked at 14:04. It's typed when the input box is back; Ask anyway adds no second copy.");
    expect(menuSub(s, makeMachine(), [], facts, now, 5, q)).toBe(WAITING);
  });
});

describe('Home (spec 5.5)', () => {
  const t0 = new Date(2026, 10, 25, 14, 2).getTime(), min = 60_000;
  const update = { itemId: 'u1', ts: t0, text: 'Done.' };
  test('cardAge: minutes under an hour, then hours', () => {
    expect(cardAge(t0, t0 + 30_000)).toBe('14:02 · just now');
    expect(cardAge(t0, t0 + 3 * min)).toBe('14:02 · 3 min old');
    expect(cardAge(t0, t0 + 59 * min)).toBe('14:02 · 59 min old');
    expect(cardAge(t0, t0 + 125 * min)).toBe('14:02 · 2h old');
  });
  test('showsLine: the why line, said as what Ask for status shows', () => {
    expect(showsLine('docs-91', { kind: 'recent', update, since: 0 }, t0 + 3 * min)).toBe('Ask for status shows the status from 14:02, which you got 3 minutes ago.');
    expect(showsLine('docs-91', { kind: 'unchanged', update }, t0 + 30 * min))
      .toBe("Ask for status shows the status from 14:02: docs-91 hasn't done anything since then (no new messages or tool calls).");
  });
  test('pendingRow: busy or idle, minutes then hours, and a queued prompt', () => {
    expect(pendingRow({ kind: 'pending', askedAt: t0 }, false, t0 + 10_000)).toBe('Asked for status just now. Waiting for its reply.');
    expect(pendingRow({ kind: 'pending', askedAt: t0 }, true, t0 + 4 * min)).toBe("Asked for status 4 min ago. It's busy, so it's in Claude's queue.");
    expect(pendingRow({ kind: 'pending', askedAt: t0 }, false, t0 + 65 * min)).toBe('Asked for status 1h 5m ago. Waiting for its reply.');
    expect(pendingRow({ kind: 'pending', askedAt: t0, queued: { tries: 1, of: 3 } }, true, t0)).toBe("Waiting to ask — Claude's input box isn't showing (resend 2 of 3)");
  });
  test('pendingHeading', () => {
    expect(pendingHeading(2)).toBe('Asked for status · 2 · waiting for the reply');
  });
});
