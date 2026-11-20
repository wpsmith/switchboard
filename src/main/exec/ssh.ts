import type { CommandRunner, MachineId, RunResult } from '../../shared/types';
import { shq } from './quote';
import { LocalRunner } from './runner';
import fs from 'node:fs';
import os from 'node:os';

export interface SshOpts {
  host: string;
  controlDir: string;
  configFile?: string;
  connectTimeoutS?: number;
  /** false: use a running master, but never start one (see SshRunner.prober). */
  master?: boolean;
}

/**
 * Returns the default control directory path: /tmp/switchboard-<uid>/ssh.
 * Short enough for macOS socket path limit (104 chars including %C hash and temp suffix).
 */
export function defaultControlDir(): string {
  const uid = os.userInfo().uid;
  return `/tmp/switchboard-${uid}/ssh`;
}

/**
 * Creates the control directory with mode 0o700 if it doesn't exist.
 */
export function ensureControlDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

/**
 * One shared connection per host (spec 6.8). BatchMode means a password, host key or other prompt
 * fails at once instead of waiting for input (Review Focus 4); ConnectTimeout bounds the connect.
 */
export function sshBaseArgs(o: SshOpts): string[] {
  const controlPath = `${o.controlDir}/%C`;
  return [
    ...(o.configFile ? ['-F', o.configFile] : []),
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${o.connectTimeoutS ?? 10}`,
    '-o', o.master === false ? 'ControlMaster=no' : 'ControlMaster=auto',
    // ssh splits -o values on whitespace, and the app's data folder is under "Application Support".
    '-o', /\s/.test(controlPath) ? `ControlPath="${controlPath}"` : `ControlPath=${controlPath}`,
    ...(o.master === false ? [] : ['-o', 'ControlPersist=10m']),
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '--',
    o.host
  ];
}

const SIGNED_OUT = ['ExpiredToken', 'The SSO session associated with this profile has expired', 'Token has expired'];
const UNREACHABLE = ['TargetNotConnected', 'Connection timed out', 'Operation timed out', 'Could not resolve hostname'];

export function classifySshError(stderr: string, _code: number): 'signed-out' | 'unreachable' | 'other' {
  if (SIGNED_OUT.some((s) => stderr.includes(s))) return 'signed-out';
  if (UNREACHABLE.some((s) => stderr.includes(s))) return 'unreachable';
  return 'other';
}

/** Runs argv on a remote host as one shell command line: the command word, then each argument shq-quoted. */
export class SshRunner implements CommandRunner {
  readonly machine: MachineId;
  private readonly local = new LocalRunner();
  private readonly base: string[];

  constructor(private readonly opts: SshOpts) {
    this.machine = opts.host;
    this.base = sshBaseArgs(opts);
  }

  /**
   * The same host for MachineMonitor's probe: through the shared connection while it's up, otherwise a
   * connection of its own. With ControlPersist, ssh sends a ProxyCommand's stderr to /dev/null, so SSM's
   * ExpiredToken (signed out) would never be seen by a probe that starts the master.
   */
  prober(): SshRunner {
    return new SshRunner({ ...this.opts, master: false });
  }

  run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult> {
    const optsWithTimeout = { ...opts, timeoutMs: opts?.timeoutMs ?? 30000 };
    return this.local.run(this.argv(argv), optsWithTimeout);
  }

  /** A command to the shared connection's master: `ssh <options> -O <cmd> ... -- <host>`. */
  control(args: string[]): Promise<RunResult> {
    return this.local.run(['ssh', ...this.base.slice(0, -2), ...args, ...this.base.slice(-2)], { timeoutMs: 10_000 });
  }

  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    return this.local.stream(this.argv(argv), onData);
  }

  private argv([cmd, ...args]: string[]): string[] {
    const word = /^[\w./-]+$/.test(cmd) ? cmd : shq(cmd);
    return ['ssh', ...this.base, [word, ...args.map(shq)].join(' ')];
  }
}
