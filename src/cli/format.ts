// What the `switchboard` command prints for a command's result (spec 5.6). Runs in the app.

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
