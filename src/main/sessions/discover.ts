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

/**
 * One `claude agents --json` entry. Interactive ones have `pid` and `status`; background ones (2.1.339) have
 * neither, only `id` and `state`. Untrusted: any field can be missing or of another type.
 */
interface AgentJsonEntry {
  pid?: unknown;
  cwd?: unknown;
  sessionId?: unknown;
  name?: unknown;
  /** "waiting": paused on the user (a permission prompt), with `waitingFor`. */
  status?: unknown;
  waitingFor?: unknown;
  state?: unknown;
}

const BUSY_STATES = new Set(['busy', 'running', 'working']);
const WAITING_STATES = new Set(['waiting', 'blocked', 'needs-input']);

/**
 * Each usable entry, normalised; one without a sessionId is dropped. Output that isn't a JSON list (an error,
 * a partial write, a CLI change) is null: it says nothing about the sessions, so none should be marked ended.
 */
export function parseAgentsJson(stdout: string): DiscoveredSession[] | null {
  let entries: unknown;
  try {
    entries = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const out: DiscoveredSession[] = [];
  for (const e of entries as AgentJsonEntry[]) {
    if (!e || typeof e !== 'object' || typeof e.sessionId !== 'string' || !e.sessionId) continue;
    // Paused on the user is idle, as after a turn that asks; any status but busy is too (done, stopped, unknown).
    const st = typeof e.status === 'string' ? e.status : typeof e.state === 'string' ? e.state : '';
    const waiting = WAITING_STATES.has(st);
    out.push({
      id: e.sessionId,
      name: typeof e.name === 'string' && e.name ? e.name : e.sessionId,
      cwd: typeof e.cwd === 'string' ? e.cwd : '',
      pid: typeof e.pid === 'number' && Number.isInteger(e.pid) ? e.pid : null,
      status: BUSY_STATES.has(st) ? 'busy' : 'idle',
      ...(waiting && { waitingFor: typeof e.waitingFor === 'string' && e.waitingFor ? e.waitingFor : 'input' }),
      tmuxPaneHint: null,
      entrypoint: null
    });
  }
  return out;
}
