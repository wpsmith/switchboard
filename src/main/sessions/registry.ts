import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, ReplyTarget, Session } from '../../shared/types';
import { LocalFollower } from '../transcript/follow';
import { parseAgentsJson } from './discover';
import { parseListPanes, parsePs, resolveTarget } from './panes';

export type LiveSession = Omit<Session, 'muted' | 'lastActivity'>;
/** Lines that were already on disk when following began (spec 6.3 catch-up); `fromStart` if that was offset 0. */
export interface CatchUp {
  fromStart: boolean;
}

const RUN_MS = 10_000;
const PANE_FORMAT = '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index} #{pane_current_command}';

interface HerdrAgent {
  name?: string;
  pane_id?: string;
  agent_session?: { value?: string };
}

/**
 * One machine's sessions (spec 6.2): `claude agents --json`, matched to tmux panes by process tree and
 * to herdr panes by Claude session id, minus headless (sdk) runs, and follows their transcripts.
 */
export class Registry {
  private paths = new Map<string, string>();
  private headless = new Map<string, boolean>(); // decided from the transcript's first entrypoint
  private followers = new Map<string, LocalFollower>();

  constructor(
    private readonly d: {
      runner: CommandRunner;
      projectsDir: string;
      offset(path: string): number;
      onLines(sessionId: string, lines: string[], newOffset: number, catchUp: CatchUp | null): void;
    }
  ) {}

  /** Live sessions, or null if `claude agents --json` failed (so nothing is marked ended). */
  async poll(): Promise<LiveSession[] | null> {
    const { runner } = this.d;
    const machine = runner.machine;
    const agents = await runner.run(['claude', 'agents', '--json'], { timeoutMs: RUN_MS });
    if (agents.code !== 0) return null;
    const [panes, ps, herdr] = await Promise.all([
      runner.run(['tmux', 'list-panes', '-a', '-F', PANE_FORMAT], { timeoutMs: RUN_MS }),
      runner.run(['ps', '-A', '-o', 'pid=,ppid='], { timeoutMs: RUN_MS }),
      runner.run(['herdr', 'agent', 'list'], { timeoutMs: RUN_MS })
    ]);
    const paneRows = panes.code === 0 ? parseListPanes(panes.stdout) : [];
    const tree = parsePs(ps.stdout);
    const herdrAgents = herdr.code === 0 ? parseHerdr(herdr.stdout) : [];

    const live: LiveSession[] = [];
    for (const s of parseAgentsJson(agents.stdout)) {
      const transcriptPath = this.transcript(s.id, s.cwd);
      if (transcriptPath && this.isHeadless(s.id, transcriptPath)) continue;
      const h = herdrAgents.find((a) => a.agent_session?.value === s.id && a.pane_id);
      let target: ReplyTarget = resolveTarget(s, machine, paneRows, tree, []);
      if (target.kind === 'none' && h) target = { kind: 'herdr', machine, pane: h.pane_id!, label: h.name ?? h.pane_id! };
      live.push({ id: s.id, machine, name: s.name, cwd: s.cwd, transcriptPath: transcriptPath ?? '', pid: s.pid, status: s.status, target });
    }
    return live;
  }

  /** Follows the transcripts of these live sessions and stops following the rest. Lines can arrive at once. */
  follow(live: LiveSession[]): void {
    const ids = new Set(live.map((s) => s.id));
    for (const [id, f] of this.followers) if (!ids.has(id)) (f.stop(), this.followers.delete(id));
    for (const s of live) {
      if (!s.transcriptPath || this.followers.has(s.id)) continue;
      const start = this.d.offset(s.transcriptPath);
      const end = fs.statSync(s.transcriptPath, { throwIfNoEntry: false })?.size ?? 0;
      let at = start;
      const f = new LocalFollower(s.transcriptPath, start, (lines, off) => {
        const catchUp = at < end ? { fromStart: start === 0 } : null; // a batch reaching past `end` is fresh anyway
        at = off;
        this.d.onLines(s.id, lines, off, catchUp);
      });
      this.followers.set(s.id, f);
      f.start();
    }
  }

  stop(): void {
    for (const f of this.followers.values()) f.stop();
    this.followers.clear();
  }

  /** `<projectsDir>/<folder>/<id>.jsonl`; the folder is usually the encoded cwd, but worktrees can log elsewhere. */
  private transcript(id: string, cwd: string): string | null {
    const known = this.paths.get(id);
    if (known) return known;
    const name = `${id}.jsonl`;
    let dirs: string[];
    try {
      dirs = [cwd.replace(/[^a-zA-Z0-9]/g, '-'), ...fs.readdirSync(this.d.projectsDir)];
    } catch {
      return null;
    }
    for (const dir of dirs) {
      const p = path.join(this.d.projectsDir, dir, name);
      if (fs.existsSync(p)) {
        this.paths.set(id, p);
        return p;
      }
    }
    return null;
  }

  // ponytail: an undecided transcript (no entrypoint yet) counts as interactive; if it later turns out
  // sdk, the session drops out of the list and is kept as ended.
  private isHeadless(id: string, file: string): boolean {
    const known = this.headless.get(id);
    if (known !== undefined) return known;
    const ep = firstEntrypoint(file);
    if (ep === null) return false;
    this.headless.set(id, ep.startsWith('sdk'));
    return ep.startsWith('sdk');
  }
}

/** The first `entrypoint` in the transcript's first 64 KB (the first lines can be snapshots without one). */
export function firstEntrypoint(file: string): string | null {
  let head = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(64 * 1024);
      head = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  for (const l of head.split('\n').slice(0, -1)) {
    try {
      const ep = JSON.parse(l).entrypoint;
      if (typeof ep === 'string') return ep;
    } catch {
      // not JSON; keep looking
    }
  }
  return null;
}

function parseHerdr(stdout: string): HerdrAgent[] {
  try {
    const agents = JSON.parse(stdout)?.result?.agents;
    return Array.isArray(agents) ? agents : [];
  } catch {
    return [];
  }
}
