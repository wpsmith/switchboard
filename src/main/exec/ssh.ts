import type { CommandRunner, MachineId, RunResult } from '../../shared/types';
import { shellLine } from './quote';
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
  /** true: for a terminal window, where ssh may ask for a password or host key (no BatchMode). */
  interactive?: boolean;
  /** Where the ssh commands run; a unit test passes one that records them instead of spawning ssh. */
  local?: CommandRunner;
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
    ...(o.interactive ? [] : ['-o', 'BatchMode=yes']),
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

/**
 * sshd's MaxSessions (default 10) caps the channels on one connection. Over it, a channel is refused and ssh
 * falls back to a connection of its own; through SSM that's a slow new session, so polls time out and the
 * machine flaps (spec 6.8: one shared connection). Followers' `tail -F` streams hold a channel for as long as
 * they run, so they may take all but `reserve`, which keeps commands from waiting on them.
 */
export class ChannelLimit {
  private static all = new Map<string, ChannelLimit>();
  private used = 0;
  private streams = 0;
  private waiting: { stream: boolean; go(release: () => void): void }[] = [];

  constructor(readonly max = 9, readonly reserve = 2) {}

  /** One limit per connection: the same control folder and host (the prober shares it). */
  static for(controlDir: string, host: string): ChannelLimit {
    const key = `${controlDir}\0${host}`;
    let l = ChannelLimit.all.get(key);
    if (!l) ChannelLimit.all.set(key, (l = new ChannelLimit()));
    return l;
  }

  /** Resolves once a channel is free, with the function that frees it again. */
  acquire(stream: boolean): Promise<() => void> {
    return new Promise((go) => {
      this.waiting.push({ stream, go });
      this.pump();
    });
  }

  // In order, but a stream waiting for a stream slot doesn't hold up the commands behind it.
  private pump(): void {
    this.waiting = this.waiting.filter((w) => {
      if (this.used >= this.max || (w.stream && this.streams >= this.max - this.reserve)) return true;
      this.used++;
      if (w.stream) this.streams++;
      let freed = false;
      w.go(() => {
        if (freed) return;
        freed = true;
        this.used--;
        if (w.stream) this.streams--;
        this.pump();
      });
      return false;
    });
  }
}

const TURNED_OFF: RunResult = { code: 255, stdout: '', stderr: 'This machine is turned off in Settings.' };

/** Runs argv on a remote host as one shell command line: the command word, then each argument shq-quoted. */
export class SshRunner implements CommandRunner {
  readonly machine: MachineId;
  private readonly local: CommandRunner;
  private readonly base: string[];
  private readonly limit: ChannelLimit;
  private readonly key: string;
  /** Per connection: the call that brought the master up, once it's up or while it's coming up. */
  private static masters = new Map<string, Promise<RunResult>>();

  /** off.closed: the host was turned off; shared with the prober. */
  constructor(private readonly opts: SshOpts, private readonly off = { closed: false }) {
    this.machine = opts.host;
    this.local = opts.local ?? new LocalRunner();
    this.base = sshBaseArgs(opts);
    this.limit = ChannelLimit.for(opts.controlDir, opts.host);
    this.key = `${opts.controlDir}\0${opts.host}`;
  }

  /**
   * With no master yet, ssh calls made at once each try to become it, and all but one say "ControlSocket ... already
   * exists, disabling multiplexing" and connect on their own (through SSM, a slow session each). So one call brings the
   * master up and the rest wait for it. Its failure is theirs: none of them could have connected either.
   */
  private async connected(): Promise<RunResult | undefined> {
    if (this.off.closed) return TURNED_OFF;
    if (this.opts.master === false) return undefined; // the prober never starts one
    let up = SshRunner.masters.get(this.key);
    if (!up) SshRunner.masters.set(this.key, (up = this.local.run(this.argv(['true']), { timeoutMs: 30000 })));
    const r = await up;
    if (r.code === 0) return undefined;
    if (SshRunner.masters.get(this.key) === up) SshRunner.masters.delete(this.key); // the next call tries again
    return r;
  }

  /** The connection went (ssh's own exit 255), or a call didn't share it: the next calls bring a master up again first. */
  private settled(r: RunResult): RunResult {
    if (r.code === 255 || r.stderr.includes('disabling multiplexing')) SshRunner.masters.delete(this.key);
    return r;
  }

  /**
   * The same host for MachineMonitor's probe: through the shared connection while it's up, otherwise a
   * connection of its own. With ControlPersist, ssh sends a ProxyCommand's stderr to /dev/null, so SSM's
   * ExpiredToken (signed out) would never be seen by a probe that starts the master.
   */
  prober(): SshRunner {
    return new SshRunner({ ...this.opts, master: false }, this.off);
  }

  /** The host was turned off (spec 6.8): the shared connection exits, and nothing runs here again, so a call in flight can't reconnect. */
  close(): Promise<RunResult> {
    const r = this.control(['-O', 'exit']);
    this.off.closed = true;
    SshRunner.masters.delete(this.key); // turned on again, a new runner brings a master up first
    return r;
  }

  // ponytail: the timeout starts once a channel is free; a command waits only on other commands, which are bounded.
  async run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult> {
    const failed = await this.connected();
    if (failed) return failed;
    const release = await this.limit.acquire(false);
    try {
      if (this.off.closed) return TURNED_OFF;
      return this.settled(await this.local.run(this.argv(argv), { ...opts, timeoutMs: opts?.timeoutMs ?? 30000 }));
    } finally {
      release();
    }
  }

  /** A command to the shared connection's master: `ssh <options> -O <cmd> ... -- <host>`. */
  control(args: string[]): Promise<RunResult> {
    if (this.off.closed) return Promise.resolve(TURNED_OFF);
    return this.local.run(['ssh', ...this.base.slice(0, -2), ...args, ...this.base.slice(-2)], { timeoutMs: 10_000 });
  }

  /** Holds a channel until it ends. Stopped while still waiting for one, it never starts (done: code 124). */
  stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    let inner: { stop(): void } | undefined;
    let stopped = false;
    const done = this.connected().then((failed) => failed ?? this.limit.acquire(true).then((release) => {
      if (stopped || this.off.closed) return (release(), { code: 124, stdout: '', stderr: '' });
      const s = this.local.stream(this.argv(argv), onData);
      inner = s;
      return s.done.finally(release).then((r) => this.settled(r));
    }));
    return {
      stop: () => {
        stopped = true;
        inner?.stop();
      },
      done
    };
  }

  /** The argv a terminal window runs to use argv interactively there: a tty, and prompts allowed (no BatchMode). */
  terminalArgv(argv: string[]): string[] {
    return ['ssh', '-t', ...sshBaseArgs({ ...this.opts, interactive: true }), shellLine(argv)];
  }

  private argv(argv: string[]): string[] {
    return ['ssh', ...this.base, shellLine(argv)];
  }
}
