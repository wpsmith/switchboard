export interface DiscoveredSession {
  id: string;
  name: string;
  cwd: string;
  pid: number | null;
  status: 'busy' | 'idle';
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
  status: 'busy' | 'idle';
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
      status: entry.status,
      tmuxPaneHint: null,
      entrypoint: null,
    }));
  } catch {
    return [];
  }
}
