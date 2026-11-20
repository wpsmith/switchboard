import type { CommandRunner, MachineId, RunResult } from '../../shared/types';
import { shq } from './quote';
import { LocalRunner } from './runner';

export interface SshOpts {
  host: string;
  controlDir: string;
  configFile?: string;
  connectTimeoutS?: number;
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
    '-o', 'ControlMaster=auto',
    // ssh splits -o values on whitespace, and the app's data folder is under "Application Support".
    '-o', /\s/.test(controlPath) ? `ControlPath="${controlPath}"` : `ControlPath=${controlPath}`,
    '-o', 'ControlPersist=10m',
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

  constructor(opts: SshOpts) {
    this.machine = opts.host;
    this.base = sshBaseArgs(opts);
  }

  run(argv: string[], opts?: { input?: string; timeoutMs?: number }): Promise<RunResult> {
    return this.local.run(this.argv(argv), opts);
  }

  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    return this.local.stream(this.argv(argv), onData);
  }

  private argv([cmd, ...args]: string[]): string[] {
    const word = /^[\w./-]+$/.test(cmd) ? cmd : shq(cmd);
    return ['ssh', ...this.base, [word, ...args.map(shq)].join(' ')];
  }
}
