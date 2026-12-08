import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, ReplyTarget, RunResult, Session } from '../../shared/types';
import { LocalFollower, RemoteFollower } from '../transcript/follow';
import { parseAgentsJson } from './discover';
import { parseListPanes, parsePs, resolveTarget } from './panes';

export type LiveSession = Omit<Session, 'muted' | 'lastActivity'>;
/**
 * Lines that were already on disk when following began (spec 6.3 catch-up); `fromStart` if that was offset 0.
 * `gap`: following began again after the machine was offline; `last`: this batch reaches what was on disk then.
 */
export interface CatchUp {
  fromStart: boolean;
  gap?: boolean;
  last?: boolean;
}

const RUN_MS = 10_000;
const HEAD_BYTES = 64 * 1024;
// Remote transcripts are in the remote user's ~/.claude/projects, found and read over the machine's connection.
const FIND_REMOTE = 'for f in "$HOME/.claude/projects/$1/$2.jsonl" "$HOME"/.claude/projects/*/"$2.jsonl"; do [ -f "$f" ] && { printf %s "$f"; exit 0; }; done; exit 1';
const failed = (r: { code: number }): boolean => r.code === 124 || r.code === 255; // timed out, or ssh itself failed
const PANE_FORMAT = '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index} #{pane_current_command}';
// A remote poll is one channel (final review Important 8): each command's output, then a line with its exit code.
// Only claude's stderr is kept, so a `claude` that won't run there can say why.
const SEP = '--switchboard-exit';
const POLL_REMOTE = ['claude agents --json', 'tmux list-panes -a -F "$1" 2>/dev/null', 'ps -A -o pid=,ppid= 2>/dev/null', 'herdr agent list 2>/dev/null']
  .map((c) => `${c}; printf '\\n${SEP} %s\\n' $?`)
  .join('; ');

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
  private followers = new Map<string, { start(): void; stop(): void; ended?: boolean }>();
  private offline = new Set<string>(); // sessions followed when the machine went offline
  private gen = 0; // bumped by stop(), so a follow() under way doesn't start followers afterwards
  private readonly remote: boolean;
  /** Why `claude agents --json` failed on the machine (its stderr), or null; shown in the machine row. */
  problem: string | null = null;
  private unreadable = false; // the last poll's agents output wasn't JSON, so the streak is already logged

  constructor(
    private readonly d: {
      runner: CommandRunner;
      projectsDir: string;
      offset(path: string): number;
      onLines(sessionId: string, lines: string[], newOffset: number, catchUp: CatchUp | null): void;
      /** A session's follower stopped by itself (a remote stream ended, a local watch failed), not by stop(). */
      onStopped?(sessionId: string): void;
    }
  ) {
    this.remote = d.runner.machine !== 'local';
  }

  /** Live sessions, or null if `claude agents --json` failed (so nothing is marked ended). */
  async poll(): Promise<LiveSession[] | null> {
    const machine = this.d.runner.machine;
    const results = await this.list();
    if (!results) return null;
    const [agents, panes, ps, herdr] = results;
    if (agents.code !== 0) {
      if (!failed(agents)) this.problem = agents.stderr.trim().slice(-500) || `claude agents --json exited ${agents.code}`; // the end says what failed
      return null;
    }
    // Not JSON is no news this round (issue #1): null, so every session keeps its state. Logged once per streak.
    const found = parseAgentsJson(agents.stdout);
    if (!found) {
      if (!this.unreadable) console.warn(`switchboard: claude agents --json on ${machine} printed something that isn't a JSON list; keeping its sessions as they are`);
      this.unreadable = true;
      return null;
    }
    this.unreadable = false;
    this.problem = null;
    // A connection lost halfway would make every pane look gone; this poll says nothing instead.
    if ([panes, ps, herdr].some(failed)) return null;
    const paneRows = panes.code === 0 ? parseListPanes(panes.stdout) : [];
    const tree = parsePs(ps.stdout);
    const herdrAgents = herdr.code === 0 ? parseHerdr(herdr.stdout) : [];

    const live: LiveSession[] = [];
    for (const s of found) {
      const transcriptPath = await this.transcript(s.id, s.cwd);
      if (transcriptPath && (await this.isHeadless(s.id, transcriptPath))) continue;
      const h = herdrAgents.find((a) => a.agent_session?.value === s.id && a.pane_id);
      let target: ReplyTarget = resolveTarget(s, machine, paneRows, tree, []);
      if (target.kind === 'none' && h) target = { kind: 'herdr', machine, pane: h.pane_id!, label: h.name ?? h.pane_id! };
      live.push({ id: s.id, machine, name: s.name, cwd: s.cwd, transcriptPath: transcriptPath ?? '', pid: s.pid, status: s.status, ...(s.waitingFor && { waitingFor: s.waitingFor }), target });
    }
    return live;
  }

  /** claude agents, then tmux panes, ps and herdr; null if the remote command didn't run through. */
  private async list(): Promise<RunResult[] | null> {
    const { runner } = this.d;
    if (this.remote) {
      const r = await runner.run(['sh', '-c', POLL_REMOTE, 'sh', PANE_FORMAT], { timeoutMs: RUN_MS });
      const parts = failed(r) ? [] : sections(r.stdout);
      if (parts.length !== 4) return null;
      parts[0].stderr = r.stderr;
      return parts;
    }
    const agents = await runner.run(['claude', 'agents', '--json'], { timeoutMs: RUN_MS });
    if (agents.code !== 0) return [agents];
    return [
      agents,
      ...(await Promise.all([
        runner.run(['tmux', 'list-panes', '-a', '-F', PANE_FORMAT], { timeoutMs: RUN_MS }),
        runner.run(['ps', '-A', '-o', 'pid=,ppid='], { timeoutMs: RUN_MS }),
        runner.run(['herdr', 'agent', 'list'], { timeoutMs: RUN_MS })
      ]))
    ];
  }

  /** Follows the transcripts of these live sessions and stops following the rest. Lines can arrive at once. */
  async follow(live: LiveSession[]): Promise<void> {
    const ids = new Set(live.map((s) => s.id));
    for (const [id, f] of this.followers) if (!ids.has(id) || f.ended) (f.stop(), this.followers.delete(id));
    const gen = this.gen;
    for (const s of live) {
      if (!s.transcriptPath || this.followers.has(s.id)) continue;
      const start = this.d.offset(s.transcriptPath);
      const end = await this.size(s.transcriptPath);
      if (gen !== this.gen || end === null || this.followers.has(s.id)) continue;
      const gap = this.offline.delete(s.id) || undefined;
      let at = start;
      const onLines = (lines: string[], off: number): void => {
        const catchUp = at < end ? { fromStart: start === 0, gap, last: off >= end } : null; // a batch reaching past `end` is fresh anyway
        at = off;
        this.d.onLines(s.id, lines, off, catchUp);
      };
      const ended = () => this.d.onStopped?.(s.id);
      const f = this.remote ? new RemoteFollower(this.d.runner, s.transcriptPath, start, onLines, ended) : new LocalFollower(s.transcriptPath, start, onLines, ended);
      this.followers.set(s.id, f);
      f.start();
    }
  }

  /** Stops following. `offline`: the machine went away, so the next follow() marks its catch-up as a gap. */
  stop(offline = false): void {
    this.gen++;
    for (const [id, f] of this.followers) {
      f.stop();
      if (offline) this.offline.add(id);
    }
    this.followers.clear();
  }

  private async size(file: string): Promise<number | null> {
    if (!this.remote) return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    const r = await this.d.runner.run(['wc', '-c', file], { timeoutMs: RUN_MS });
    return r.code === 0 ? parseInt(r.stdout, 10) : null;
  }

  /** `<projectsDir>/<folder>/<id>.jsonl`; the folder is usually the encoded cwd, but worktrees can log elsewhere. */
  private async transcript(id: string, cwd: string): Promise<string | null> {
    const known = this.paths.get(id);
    if (known) return known;
    if (this.remote) {
      const r = await this.d.runner.run(['sh', '-c', FIND_REMOTE, 'sh', encode(cwd), id], { timeoutMs: RUN_MS });
      if (r.code !== 0 || !r.stdout) return null;
      this.paths.set(id, r.stdout);
      return r.stdout;
    }
    const name = `${id}.jsonl`;
    let dirs: string[];
    try {
      dirs = [encode(cwd), ...fs.readdirSync(this.d.projectsDir)];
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
  private async isHeadless(id: string, file: string): Promise<boolean> {
    const known = this.headless.get(id);
    if (known !== undefined) return known;
    let ep: string | null;
    if (this.remote) {
      const r = await this.d.runner.run(['head', '-c', String(HEAD_BYTES), file], { timeoutMs: RUN_MS });
      ep = r.code === 0 ? entrypointIn(r.stdout) : null;
    } else ep = firstEntrypoint(file);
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
      const buf = Buffer.alloc(HEAD_BYTES);
      head = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  return entrypointIn(head);
}

/** The first `entrypoint` among the complete lines of a transcript's head. */
function entrypointIn(head: string): string | null {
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

/** POLL_REMOTE's output, split back into one result per command. */
function sections(stdout: string): RunResult[] {
  const out: RunResult[] = [];
  let at = 0;
  for (const m of stdout.matchAll(new RegExp(`\\n${SEP} (\\d+)\\n`, 'g'))) {
    out.push({ code: Number(m[1]), stdout: stdout.slice(at, m.index), stderr: '' });
    at = m.index + m[0].length;
  }
  return out;
}

/** Claude Code's project folder name for a cwd. */
const encode = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function parseHerdr(stdout: string): HerdrAgent[] {
  try {
    const agents = JSON.parse(stdout)?.result?.agents;
    return Array.isArray(agents) ? agents : [];
  } catch {
    return [];
  }
}
