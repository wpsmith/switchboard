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

  /** tmuxPrefix (e.g. ['-L', 'switchboard-test-1']) goes right after `tmux` on every tmux call. */
  constructor(opts?: { env?: NodeJS.ProcessEnv; tmuxPrefix?: string[] }) {
    this.env = opts?.env;
    this.tmuxPrefix = opts?.tmuxPrefix ?? [];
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
    let killed = false;
    child.stdout.setEncoding('utf8').on('data', onData);
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    child.stdin.on('error', () => {}); // the child may exit before reading its input
    child.stdin.end(input);
    const stop = (): void => {
      if (killed) return;
      killed = true;
      try {
        if (child.pid !== undefined && child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
      // An ssh ControlMaster holds the client's stdio fds in another session, so the pipes may never
      // close by themselves; 'close' fires once the child exits and these are destroyed.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const done = new Promise<RunResult>((resolve) => {
      child.on('error', (e) => resolve({ code: 127, stdout: '', stderr: stderr + e.message }));
      child.on('close', (code) => resolve({ code: killed ? 124 : (code ?? 128), stdout: '', stderr }));
    });
    return { stop, done };
  }
}
