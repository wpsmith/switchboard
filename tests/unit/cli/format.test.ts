import { describe, expect, it } from 'vitest';
import { formatResult } from '../../../src/cli/format';

const at = (h: number, m: number) => new Date(2026, 10, 22, h, m).getTime();   // local time, so the clock reads h:mm in any zone
const asks = [
  { id: 'a1', question: 'Which SMTP port should it use locally,\n1025 or 2525?', since: at(9, 5), sessionName: 'mail-b8', machineLabel: 'This Mac' },
  { id: 'a2', question: 'Ship it?', since: at(14, 30), sessionName: '', machineLabel: 'Box' }
];

describe('formatResult (spec 5.6)', () => {
  it('prints one line per waiting ask: clock, agent, machine, question', () => {
    expect(formatResult('asks.listWaiting', asks, false)).toBe(
      '09:05  mail-b8  This Mac  Which SMTP port should it use locally, 1025 or 2525?\n' +
      '14:30  -  Box  Ship it?\n'
    );
    expect(formatResult('asks.listWaiting', [], false)).toBe('Nothing is waiting on you.\n');
  });

  it('round-trips with --json', () => {
    expect(JSON.parse(formatResult('asks.listWaiting', asks, true))).toEqual(asks);
    expect(JSON.parse(formatResult('asks.listWaiting', [], true))).toEqual([]);
  });

  it('prints the new agent’s name and where it runs', () => {
    expect(formatResult('agent.newSession', { name: 'cli-x', where: 'tmux', receipt: 'Started' }, false)).toBe('Started cli-x in tmux\n');
  });

  it('prints any other value as JSON, a message as itself, and nothing for no value', () => {
    expect(JSON.parse(formatResult('app.toggleSounds', { soundsOn: true }, false))).toEqual({ soundsOn: true });
    expect(formatResult('agent.send', 'Typed into mail-b8', false)).toBe('Typed into mail-b8\n');
    expect(formatResult('app.focus', undefined, false)).toBe('');
  });
});
