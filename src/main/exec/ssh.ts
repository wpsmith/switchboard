import type { CommandRunner, MachineId, RunResult } from '../../shared/types';
import { shellLine } from './quote';
import { signInNeeded } from '../aws/cli';
import { LocalRunner } from './runner';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

export interface SshOpts {
  host: string;
  controlDir: string;
  configFile?: string;
  connectTimeoutS?: number;
  /** false: use the master while it's up, but never start one (see SshRunner.prober). */
  master?: boolean;
  /** true: for a terminal window, where ssh may ask for a password or host key (no BatchMode). */
  interactive?: boolean;
  /** Where the ssh commands run; a unit test passes one that records them instead of spawning ssh. */
  local?: CommandRunner;
}

/**
 * The control directory: /tmp/switchboard-<uid>-<8 hex of instance>/ssh. One per Switchboard (`instance` names it:
 * its program and data folder), so a dev build, the installed app and test runs never share, or end, a master.
 * Short enough for macOS socket path limit (104 chars including %C hash and temp suffix).
 */
export function defaultControlDir(instance: string): string {
  const uid = os.userInfo().uid;
  return `/tmp/switchboard-${uid}-${createHash('sha256').update(instance).digest('hex').slice(0, 8)}/ssh`;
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
 * ControlMaster=no: a call uses the master SshRunner runs, and never becomes one itself (see SshRunner.connected).
 */
export function sshBaseArgs(o: SshOpts): string[] {
  const controlPath = `${o.controlDir}/%C`;
  return [
    ...(o.configFile ? ['-F', o.configFile] : []),
    ...(o.interactive ? [] : ['-o', 'BatchMode=yes']),
    '-o', `ConnectTimeout=${o.connectTimeoutS ?? 10}`,
    '-o', 'ControlMaster=no',
    // ssh splits -o values on whitespace, and the app's data folder is under "Application Support".
    '-o', /\s/.test(controlPath) ? `ControlPath="${controlPath}"` : `ControlPath=${controlPath}`,
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=2',
    '--',
    o.host
  ];
}

const UNREACHABLE = ['TargetNotConnected', 'Connection timed out', 'Operation timed out', 'Could not resolve hostname'];

export function classifySshError(stderr: string, _code: number): 'signed-out' | 'unreachable' | 'other' {
  if (signInNeeded(stderr)) return 'signed-out';
  // ssh's own ConnectTimeout, before the ProxyCommand said anything: `aws ssm start-session` slow to print ExpiredToken
  // on a busy Mac, say. Read as unreachable, a signed-out host was told unreachable and then signed out (remote.int).
  if (stderr.includes('during banner exchange')) return 'other';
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
const UP: RunResult = { code: 0, stdout: '', stderr: '' };
/** How long a master gets to connect: a command's 30 s, or longer when ConnectTimeout alone allows more. */
const masterMs = (o: SshOpts): number => Math.max(30_000, ((o.connectTimeoutS ?? 10) + 20) * 1000);
const MASTER_POLL_MS = 250; // how often `-O check` asks whether it's listening yet
interface Master {
  ready: Promise<RunResult>;
  stop(): void;
}

/** Runs argv on a remote host as one shell command line: the command word, then each argument shq-quoted. */
export class SshRunner implements CommandRunner {
  readonly machine: MachineId;
  private readonly local: CommandRunner;
  private readonly base: string[];
  private readonly limit: ChannelLimit;
  private readonly key: string;
  /** Per connection: the master SshRunner runs, once it's up or while it's coming up. */
  private static masters = new Map<string, Master>();

  /** off.closed: the host was turned off; shared with the prober. */
  constructor(private readonly opts: SshOpts, private readonly off = { closed: false }) {
    this.machine = opts.host;
    this.local = opts.local ?? new LocalRunner({ reap: true });
    this.base = sshBaseArgs(opts);
    this.limit = ChannelLimit.for(opts.controlDir, opts.host);
    this.key = `${opts.controlDir}\0${opts.host}`;
  }

  /**
   * One master per connection, which this class runs and ends, never ssh's ControlPersist: a master that forked into
   * the background outlived the app, and when it exited it hung up only its ProxyCommand (`aws ssm start-session`),
   * leaving session-manager-plugin orphaned under launchd. Run here, the master, its ProxyCommand and the plugin share
   * one process group, which ends with it. Calls made at once wait for the one master rather than racing to be it, and
   * its failure is theirs: none of them could have connected either.
   */
  private async connected(): Promise<RunResult | undefined> {
    if (this.off.closed) return TURNED_OFF;
    if (this.opts.master === false) return undefined; // the prober never starts one
    let m = SshRunner.masters.get(this.key);
    if (!m) SshRunner.masters.set(this.key, (m = this.startMaster()));
    const r = await m.ready;
    if (r.code === 0) return undefined;
    if (SshRunner.masters.get(this.key) === m) SshRunner.masters.delete(this.key); // the next call tries again
    return r;
  }

  private startMaster(): Master {
    const key = this.key;
    let proc: { stop(): void } | undefined, stopped = false;
    const m: Master = { ready: Promise.resolve(UP), stop: () => ((stopped = true), proc?.stop()) };
    m.ready = (async () => {
      const old = await this.control(['-O', 'check']);
      if (old.code === 0) await this.endStale(old.stderr);
      if (stopped || this.off.closed) return TURNED_OFF; // closed while that ran: start nothing
      // ControlPersist=no and ForkAfterAuthentication=no: a `Host *` line in ~/.ssh/config must not send it to the
      // background, where it would escape its group (and the foreground's exit 0 would read as a failure).
      // ControlMaster=auto, not yes: only auto removes the socket a master killed with SIGKILL left (no master answers
      // by now), so a stale file can't block the host for good.
      const s = this.local.stream(['ssh', '-o', 'ControlMaster=auto', '-o', 'ControlPersist=no', '-o', 'ForkAfterAuthentication=no', '-N', ...this.base], () => {});
      proc = s;
      let ended: RunResult | undefined;
      void s.done.then((r) => {
        ended = r;
        if (SshRunner.masters.get(key) === m) SshRunner.masters.delete(key); // gone: the next call starts another
      });
      for (const t0 = Date.now(); ; await new Promise((r) => setTimeout(r, MASTER_POLL_MS))) {
        if (ended) return ended.code === 0 ? { ...ended, code: 255 } : ended; // it couldn't connect: why is on stderr
        if ((await this.control(['-O', 'check'])).code === 0) return UP;
        if (Date.now() - t0 > masterMs(this.opts)) return (s.stop(), { code: 124, stdout: '', stderr: `No connection to ${this.machine} within ${masterMs(this.opts) / 1000} s.` });
      }
    })();
    return m;
  }

  /**
   * A master that answers isn't this one's: a crash left it. One this class ran leads its own group with its
   * ProxyCommand, so that group ends; `-O exit` would hang up only the ProxyCommand and orphan its plugin. An older
   * build's ControlPersist master leads no group, so it gets `-O exit`.
   */
  private async endStale(check: string): Promise<void> {
    const pid = Number(/pid=(\d+)/.exec(check)?.[1]);
    let ended = false;
    try {
      if (pid > 1) ended = process.kill(-pid, 'SIGTERM');
    } catch {
      // not a group leader
    }
    if (!ended) await this.control(['-O', 'exit']);
    // Until its socket is gone: a new master can't listen while it's there, and would run unshared.
    for (let i = 0; i < 20 && (await this.control(['-O', 'check'])).code === 0; i++) await new Promise((r) => setTimeout(r, MASTER_POLL_MS));
  }

  /** Ends every master: the app is quitting. */
  static closeAll(): void {
    for (const m of SshRunner.masters.values()) m.stop();
    SshRunner.masters.clear();
  }

  /**
   * The same host for MachineMonitor's probe: through the shared connection while it's up, otherwise a
   * connection of its own, so a probe never waits on a master coming up.
   */
  prober(): SshRunner {
    return new SshRunner({ ...this.opts, master: false }, this.off);
  }

  /** The host was turned off (spec 6.8): its master ends, and nothing runs here again, so a call in flight can't reconnect. */
  close(): Promise<RunResult> {
    this.off.closed = true;
    SshRunner.masters.get(this.key)?.stop();
    SshRunner.masters.delete(this.key); // turned on again, a new runner starts a master first
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  }

  // ponytail: the timeout starts once a channel is free; a command waits only on other commands, which are bounded.
  async run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult> {
    const failed = await this.connected();
    if (failed) return failed;
    const release = await this.limit.acquire(false);
    try {
      if (this.off.closed) return TURNED_OFF;
      return await this.local.run(this.argv(argv), { ...opts, timeoutMs: opts?.timeoutMs ?? 30000 });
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
      return s.done.finally(release);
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
