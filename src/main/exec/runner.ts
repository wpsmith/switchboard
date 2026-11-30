import { spawn } from 'node:child_process';
import type { CommandRunner, MachineId, RunResult } from '../../shared/types';

/**
 * Runs argv directly, never through a shell (spawn with shell off, same as execFile).
 * spawn rather than execFile: no maxBuffer cap, and a timeout kills the whole process group,
 * so a grandchild holding stdout open can't keep the call waiting.
 */
export class LocalRunner implements CommandRunner {
  readonly machine: MachineId = 'local';
  private readonly env?: NodeJS.ProcessEnv;
  private readonly tmuxPrefix: string[];
  private readonly reap: boolean;

  /**
   * tmuxPrefix (e.g. ['-L', 'switchboard-test-1']) goes right after `tmux` on every tmux call. reap: when a command
   * exits, end what it left in its process group. ssh needs it: it hangs up only its ProxyCommand (`aws ssm
   * start-session`), whose own child, session-manager-plugin, would otherwise live on under launchd.
   */
  constructor(opts?: { env?: NodeJS.ProcessEnv; tmuxPrefix?: string[]; reap?: boolean }) {
    this.env = opts?.env;
    this.tmuxPrefix = opts?.tmuxPrefix ?? [];
    this.reap = opts?.reap ?? false;
  }

  run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult> {
    let stdout = '';
    const p = this.start(argv, (c) => (stdout += c), opts?.input);
    const timer = opts?.timeoutMs === undefined ? undefined : setTimeout(p.stop, opts.timeoutMs);
    return p.done.then((r) => {
      clearTimeout(timer);
      return { ...r, stdout };
    });
  }

  /** argv as it runs here, with the tmux prefix; also what a terminal window runs for it (Show in terminal). */
  terminalArgv([cmd, ...rest]: string[]): string[] {
    return cmd === 'tmux' ? [cmd, ...this.tmuxPrefix, ...rest] : [cmd, ...rest];
  }

  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    return this.start(argv, onData);
  }

  // done.stdout is always '' here: output goes to onData, so endless streams don't pile up in memory.
  private start(argv: string[], onData: (chunk: string) => void, input?: string | Uint8Array): { stop(): void; done: Promise<RunResult> } {
    const [cmd, ...args] = this.terminalArgv(argv);
    const child = spawn(cmd, args, { env: this.env ?? process.env, detached: true, stdio: 'pipe' });
    let stderr = '';
    let killed = false, closed = false;
    const reaped = (): boolean => child.exitCode !== null || child.signalCode !== null;
    child.stdout.setEncoding('utf8').on('data', onData);
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    child.stdin.on('error', () => {}); // the child may exit before reading its input
    child.stdin.end(input);
    const stop = (): void => {
      if (killed || closed) return; // ended, and its pipes with it: its group id may already be another's
      killed = true;
      // The whole group, even once the command itself has exited: what it started may still hold the pipes.
      if (child.pid !== undefined) endGroup(child.pid, reaped);
      // An ssh ControlMaster holds the client's stdio fds in another session, so the pipes may never
      // close by themselves; 'close' fires once the child exits and these are destroyed.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    if (this.reap) child.on('exit', () => child.pid !== undefined && endGroup(child.pid, reaped));
    const done = new Promise<RunResult>((resolve) => {
      child.on('error', (e) => resolve({ code: 127, stdout: '', stderr: stderr + e.message }));
      child.on('close', (code) => {
        closed = true;
        resolve({ code: killed ? 124 : (code ?? 128), stdout: '', stderr });
      });
    });
    return { stop, done };
  }
}

const GRACE_MS = 2000;

/** Whether a process has this pid: one does while it runs, and until it's reaped. */
function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // another user's
  }
}

/**
 * SIGTERM to the process group (spawn's `detached` made the command its leader), then SIGKILL to what's left after
 * GRACE_MS, each only while the group is still ours. macOS hands a freed pid out again within seconds, so once the
 * leader is reaped, a process with its pid is a newcomer, likely leading its own group under that id. No pid is given
 * out while a group holds it, so while there's none, a group with that id is still ours (or empty).
 */
// ponytail: a pid given out between the check and the kill (microseconds) is still reached. A pidfd would close
// that, but macOS has none.
export function endGroup(pgid: number, leaderReaped: () => boolean): void {
  const kill = (sig: NodeJS.Signals): boolean => {
    if (leaderReaped() && exists(pgid)) return false; // its id is another program's now
    try {
      process.kill(-pgid, sig);
      return true;
    } catch {
      return false; // the group is gone
    }
  };
  if (kill('SIGTERM')) setTimeout(() => kill('SIGKILL'), GRACE_MS).unref();
}
