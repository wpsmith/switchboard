// What the `switchboard` command prints for a command's result (spec 5.6). Runs in the app.
import type { AskStatusResult } from '../shared/status';

interface WaitingAsk {
  question: string;
  since: number;
  sessionName?: string;
  machineLabel?: string;
}

const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const line = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** With `json`, the value as JSON. Otherwise a per-command text, a message as itself, or JSON. Ends in a newline unless empty. */
export function formatResult(id: string, value: unknown, json: boolean): string {
  if (value === undefined) return '';
  if (json) return `${JSON.stringify(value, null, 2)}\n`;
  if (id === 'asks.listWaiting' && Array.isArray(value)) {
    const asks = value as WaitingAsk[];
    if (!asks.length) return 'Nothing is waiting on you.\n';
    return asks.map((a) => `${clock(a.since)}  ${a.sessionName || '-'}  ${a.machineLabel ?? ''}  ${line(a.question)}\n`).join('');
  }
  if (id === 'agent.newSession') {
    const v = value as { name?: string; where?: string };
    return `Started ${v.name} in ${v.where}\n`;
  }
  return typeof value === 'string' ? `${value}\n` : `${JSON.stringify(value, null, 2)}\n`;
}

export interface Printed {
  exit: number;
  stdout: string;
  stderr: string;
}

/**
 * A command's whole terminal output. `switchboard status` (ask-for-status spec 5.9): sent, the receipt; with --wait,
 * the receipt on stderr and the reply on stdout, exit 3 for none in time; shown instead, the why line on stderr and the
 * update on stdout. --json: `{ asked, reused?, from?, reason?, update?, receipt?, reply? }`. Others: formatResult, exit 0.
 */
export function formatReply(id: string, value: unknown, json: boolean): Printed {
  if (id !== 'agent.askStatus' || !value) return { exit: 0, stdout: formatResult(id, value, json), stderr: '' };
  const r = value as AskStatusResult;
  const exit = 'reply' in r && r.reply === null ? 3 : 0;
  const md = (s: string | undefined) => (s ? `${s}\n` : '');
  if (r.asked) {
    if (json) return { exit, stdout: formatResult(id, r, true), stderr: '' };
    if (!('reply' in r)) return { exit, stdout: md(r.receipt), stderr: '' };
    return { exit, stdout: md(r.reply?.text), stderr: md(r.receipt) + (r.reply ? '' : 'No reply came in time (it was still asked).\n') };
  }
  if (!('shown' in r)) return { exit: 1, stdout: '', stderr: md(r.detail) }; // the command throws on held; never here
  if (json) {
    const out = { asked: false, reused: r.shown, from: r.update?.ts ?? r.askedAt, reason: r.reason, ...(r.update && { update: r.update }) };
    return { exit, stdout: formatResult(id, out, true), stderr: '' };
  }
  return { exit, stdout: md(r.update?.text), stderr: md(r.reason) };
}
