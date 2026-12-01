import { describe, expect, it } from 'vitest';
import { formatReply, formatResult } from '../../../src/cli/format';
import type { AskStatusResult } from '../../../src/shared/status';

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

describe('formatReply for switchboard status (ask-for-status spec 5.9)', () => {
  const S = 'agent.askStatus';
  const receipt = 'Asked for status at 14:05. Typed into tmux pane %1.';
  const update = { itemId: 'i9', ts: at(14, 2), text: '## Done\n- the parser' };

  it('sent: the receipt on stdout, exit 0', () => {
    expect(formatReply(S, { asked: true, receipt }, false)).toEqual({ exit: 0, stdout: `${receipt}\n`, stderr: '' });
  });

  it('--wait: the receipt as progress on stderr, the reply on stdout; no reply in time is exit 3', () => {
    expect(formatReply(S, { asked: true, receipt, reply: update }, false)).toEqual({ exit: 0, stdout: '## Done\n- the parser\n', stderr: `${receipt}\n` });
    expect(formatReply(S, { asked: true, receipt, reply: null }, false)).toEqual({
      exit: 3, stdout: '', stderr: `${receipt}\nNo reply came in time (it was still asked).\n`
    });
  });

  it('shown instead: the why line on stderr, the update on stdout (none while pending), exit 0', () => {
    const recent: AskStatusResult = { asked: false, shown: 'recent', reason: 'Showing the status from 14:02, which you got 3 minutes ago.', more: 'm', update };
    expect(formatReply(S, recent, false)).toEqual({ exit: 0, stdout: '## Done\n- the parser\n', stderr: `${recent.reason}\n` });
    const queued: AskStatusResult = { asked: false, shown: 'pending', reason: "Waiting to ask — Claude's input box isn't showing (resend 2 of 3)", more: 'm', askedAt: at(14, 4) };
    expect(formatReply(S, queued, false)).toEqual({ exit: 0, stdout: '', stderr: `${queued.reason}\n` });
  });

  it('--json: { asked, reused?, from?, reason?, update?, receipt?, reply? }, with the same exit codes', () => {
    const out = (v: AskStatusResult) => { const r = formatReply(S, v, true); return { exit: r.exit, stderr: r.stderr, json: JSON.parse(r.stdout) as unknown }; };
    expect(out({ asked: true, receipt })).toEqual({ exit: 0, stderr: '', json: { asked: true, receipt } });
    expect(out({ asked: true, receipt, reply: null })).toEqual({ exit: 3, stderr: '', json: { asked: true, receipt, reply: null } });
    expect(out({ asked: true, receipt, reply: update })).toEqual({ exit: 0, stderr: '', json: { asked: true, receipt, reply: update } });
    expect(out({ asked: false, shown: 'unchanged', reason: 'r', more: 'm', update })).toEqual({
      exit: 0, stderr: '', json: { asked: false, reused: 'unchanged', from: update.ts, reason: 'r', update }
    });
    expect(out({ asked: false, shown: 'pending', reason: 'r', more: 'm', askedAt: at(14, 4) })).toEqual({
      exit: 0, stderr: '', json: { asked: false, reused: 'pending', from: at(14, 4), reason: 'r' }
    });
  });

  it('any other command: formatResult on stdout, exit 0', () => {
    expect(formatReply('agent.send', 'Typed into claymore-b8', false)).toEqual({ exit: 0, stdout: 'Typed into claymore-b8\n', stderr: '' });
  });
});
