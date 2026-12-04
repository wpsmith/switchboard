export interface DiscoveredSession {
  id: string;
  name: string;
  cwd: string;
  pid: number | null;
  status: 'busy' | 'idle';
  /** Paused mid-turn on the user (the poll's "waiting"): what for. */
  waitingFor?: string;
  tmuxPaneHint: string | null;
  entrypoint: string | null;
}

interface AgentJsonEntry {
  pid: number;
  cwd: string;
  kind: string;
  startedAt: number;
  sessionId: string;
  name: string;
  /** "waiting": paused on the user (a permission prompt), with `waitingFor`. */
  status: 'busy' | 'idle' | 'waiting';
  waitingFor?: string;
  state?: string;
  id?: string;
}

export function parseAgentsJson(stdout: string): DiscoveredSession[] {
  try {
    const entries: AgentJsonEntry[] = JSON.parse(stdout);
    return entries.map(entry => ({
      id: entry.sessionId,
      name: entry.name,
      cwd: entry.cwd,
      pid: entry.pid,
      // Paused on the user is idle, as after a turn that asks; any status but busy is too.
      status: entry.status === 'busy' ? 'busy' : 'idle',
      ...(entry.status === 'waiting' && { waitingFor: entry.waitingFor || 'input' }),
      tmuxPaneHint: null,
      entrypoint: null,
    }));
  } catch {
    return [];
  }
}
