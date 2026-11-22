import { describe, expect, it } from 'vitest';
import type { Ask, ThreadItem } from '../../../src/shared/types';
import { answerFromApp, closeFailures, closeOnUserMessage, markHandled, reopen } from '../../../src/main/asks/lifecycle';

function ask(id: string, since: number, over: Partial<Ask> = {}): Ask {
  return {
    id,
    sessionId: 's1',
    machine: 'local',
    kind: 'text',
    itemId: `i-${id}`,
    question: 'Which port?',
    context: '',
    options: [],
    blocked: false,
    since,
    state: 'open',
    answerItemId: null,
    closedAt: null,
    ...over
  };
}

const typed: ThreadItem = { id: 'm1', sessionId: 's1', kind: 'user', ts: 500, text: 'use 2525', source: 'terminal' };

describe('closeOnUserMessage', () => {
  const now = 1000;

  it('closes only the newest open ask, as answered-in-terminal', () => {
    const A = ask('A', 100);
    const B = ask('B', 200);
    expect(closeOnUserMessage([B, A], typed, now)).toEqual([{ ...B, state: 'answered-in-terminal', answerItemId: 'm1', closedAt: now }]);
    expect(A.state).toBe('open');
  });

  it('treats a user item without a source as typed in the terminal', () => {
    const { source: _source, ...noSource } = typed;
    expect(closeOnUserMessage([ask('A', 100)], noSource, now)).toHaveLength(1);
  });

  it('two asks raised in the same millisecond: the later one in raise order is the newest (T22)', () => {
    const A = ask('A', 100);
    const B = ask('B', 100);
    expect(closeOnUserMessage([A, B], typed, now)).toEqual([{ ...B, state: 'answered-in-terminal', answerItemId: 'm1', closedAt: now }]);
  });

  it('ignores items that are not user messages, or were sent from the app', () => {
    const open = [ask('A', 100)];
    expect(closeOnUserMessage(open, { ...typed, kind: 'agent' }, now)).toEqual([]);
    expect(closeOnUserMessage(open, { ...typed, source: 'app' }, now)).toEqual([]);
  });

  it('ignores asks of other sessions, closed asks and asks newer than the message', () => {
    expect(
      closeOnUserMessage(
        [ask('X', 100, { sessionId: 's2' }), ask('Y', 300, { state: 'handled' }), ask('Z', 600)],
        typed,
        now
      )
    ).toEqual([]);
  });

  it('leaves reviews and machine sign-ins to their own closing rules', () => {
    expect(closeOnUserMessage([ask('R', 100, { kind: 'review' })], typed, now)).toEqual([]);
  });
});

describe('ask state changes', () => {
  const now = 1000;

  it('reopen makes an ask open again and unlinks the answer', () => {
    const B = { ...ask('B', 200), state: 'answered-in-terminal' as const, answerItemId: 'm1', closedAt: 500 };
    expect(reopen(B)).toEqual({ ...B, state: 'open', answerItemId: null, closedAt: null });
  });

  it('answerFromApp marks it answered and links the item', () => {
    expect(answerFromApp(ask('A', 100), { ...typed, source: 'app' }, now)).toMatchObject({
      state: 'answered',
      answerItemId: 'm1',
      closedAt: now
    });
  });

  it('markHandled marks it handled', () => {
    expect(markHandled(ask('A', 100), now)).toMatchObject({
      state: 'handled',
      closedAt: now
    });
  });
});

describe('closeFailures', () => {
  const now = 1000;
  const fail = ask('F', 100, { kind: 'failure', blocked: true });
  const textAsk = ask('T', 200);

  it('a terminal user item closes the failure as answered-in-terminal', () => {
    expect(closeFailures([fail, textAsk], typed, now)).toEqual([{ ...fail, state: 'answered-in-terminal', answerItemId: 'm1', closedAt: now }]);
  });

  it('an app item with no askId closes it as answered', () => {
    const sent: ThreadItem = { ...typed, id: 'm2', text: 'continue', source: 'app' };
    expect(closeFailures([fail], sent, now)).toEqual([{ ...fail, state: 'answered', answerItemId: 'm2', closedAt: now }]);
  });

  it('an item from another session, or from before the failure, closes nothing', () => {
    expect(closeFailures([fail], { ...typed, sessionId: 's2' }, now)).toEqual([]);
    expect(closeFailures([fail], { ...typed, ts: 50 }, now)).toEqual([]);
  });
});
