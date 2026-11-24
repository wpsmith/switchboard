import { describe, it, expect } from 'vitest';
import { dueReminders } from '../../../src/main/notify/reminders';
import type { Ask, Settings } from '../../../src/shared/types';

describe('dueReminders', () => {
  const notifySettings: Settings['notify'] = {
    delivery: {
      blocked: 'panel+sound',
      'went-ahead': 'panel',
      update: 'panel',
      reminder: 'panel',
      failed: 'panel+sound',
      machine: 'panel',
      'turn-finished': 'badge',
    },
    reminderEveryMin: 30,
    reminderMax: 3,
    quiet: { on: false, from: '19:00', to: '08:00' },
    soundsOn: true,
  };

  it('notify.reminderEveryMin and notify.reminderMax: every 15 minutes, once at most', () => {
    const s = { ...notifySettings, reminderEveryMin: 15 as const, reminderMax: 1 as const };
    const now = Date.now();
    const ask = { id: 'ask-1', sessionId: 'sess-1', machine: 'local', kind: 'text', itemId: 'item-1', question: 'Q?', context: '', options: [], blocked: true, since: now - 16 * 60_000, state: 'open', answerItemId: null } as Ask;
    expect(dueReminders([ask], new Map(), now, s), 'due after 15, not 30').toEqual(['ask-1']);
    expect(dueReminders([ask], new Map(), now, notifySettings), 'the default waits 30').toEqual([]);
    expect(dueReminders([{ ...ask, since: now - 90 * 60_000 }], new Map([['ask-1', [now - 20 * 60_000]]]), now, s), 'one sent is the most').toEqual([]);
  });

  it('returns ask id when it has waited 31 minutes with no reminders sent', () => {
    const asks: Ask[] = [
      {
        id: 'ask-1',
        sessionId: 'sess-1',
        machine: 'local',
        kind: 'text',
        itemId: 'item-1',
        question: 'What should I do?',
        context: '',
        options: [],
        blocked: true,
        since: Date.now() - 31 * 60 * 1000,
        state: 'open',
        answerItemId: null,
      },
    ];
    const sent = new Map<string, number[]>();
    const result = dueReminders(asks, sent, Date.now(), notifySettings);
    expect(result).toEqual(['ask-1']);
  });

  it('returns empty array when ask has not waited long enough', () => {
    const asks: Ask[] = [
      {
        id: 'ask-1',
        sessionId: 'sess-1',
        machine: 'local',
        kind: 'text',
        itemId: 'item-1',
        question: 'What should I do?',
        context: '',
        options: [],
        blocked: true,
        since: Date.now() - 29 * 60 * 1000,
        state: 'open',
        answerItemId: null,
      },
    ];
    const sent = new Map<string, number[]>();
    const result = dueReminders(asks, sent, Date.now(), notifySettings);
    expect(result).toEqual([]);
  });

  it('returns empty array after max reminders sent', () => {
    const asks: Ask[] = [
      {
        id: 'ask-1',
        sessionId: 'sess-1',
        machine: 'local',
        kind: 'text',
        itemId: 'item-1',
        question: 'What should I do?',
        context: '',
        options: [],
        blocked: true,
        since: Date.now() - 100 * 60 * 1000,
        state: 'open',
        answerItemId: null,
      },
    ];
    const sent = new Map<string, number[]>([
      ['ask-1', [Date.now() - 90 * 60 * 1000, Date.now() - 60 * 60 * 1000, Date.now() - 30 * 60 * 1000]],
    ]);
    const result = dueReminders(asks, sent, Date.now(), notifySettings);
    expect(result).toEqual([]);
  });

  it('returns empty array for answered asks', () => {
    const asks: Ask[] = [
      {
        id: 'ask-1',
        sessionId: 'sess-1',
        machine: 'local',
        kind: 'text',
        itemId: 'item-1',
        question: 'What should I do?',
        context: '',
        options: [],
        blocked: true,
        since: Date.now() - 100 * 60 * 1000,
        state: 'answered',
        answerItemId: 'answer-1',
      },
    ];
    const sent = new Map<string, number[]>();
    const result = dueReminders(asks, sent, Date.now(), notifySettings);
    expect(result).toEqual([]);
  });
});
