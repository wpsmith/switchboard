// Core and remote machines (spec 6.4 machine ask, 6.8 signing in again and host toggles; Task 29a).
// MOCK: every CommandRunner is a fake. The remote ones answer the probe (`true`) with whatever the test sets, and
// the session poll (one `sh -c` running `claude agents --json` and the rest) with whatever `listed` says; the local one records calls, so `aws sso login` never really runs.
// The clipboard is a fake too. Everything else is real: an in-memory SQLite Repo, AskDetector and Sender.
import { afterEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import { SshRunner } from '../../src/main/exec/ssh';
import type { SshHost } from '../../src/main/machines/sshconfig';
import type { CommandRunner, MachineId, RunResult } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';

const EXPIRED = 'An error occurred (ExpiredToken) when calling the StartSession operation: The security token included in the request is expired';
const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });

async function until<T>(f: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface Fake extends CommandRunner {
  calls: string[][];
  probe: RunResult;
  listed: RunResult;
}

// The remote poll's output as sh prints it: each command's output, then its exit code (no sessions, no panes).
const NONE = ok(['[]', '', '', ''].map((out) => `${out}\n--switchboard-exit 0\n`).join(''));
const isPoll = (argv: string[]) => argv[0] === 'sh' && argv[2]?.includes('claude agents --json');

function fakeRunner(machine: MachineId): Fake {
  const r: Fake = {
    machine,
    calls: [],
    probe: ok(),
    listed: NONE,
    async run(argv) {
      r.calls.push(argv);
      if (argv[0] === 'true') return r.probe;
      if (isPoll(argv)) return r.listed;
      if (argv[0] === 'claude' || argv[0] === 'herdr') return ok('[]');
      if (argv[0] === 'lavish-axi') return ok('sessions[0]{file,status,url,pending_prompts,listener}:\n');
      return ok();
    },
    stream() {
      throw new Error('not used');
    }
  };
  return r;
}

let core: Core | null = null;
let tmp = '';
afterEach(async () => {
  await core?.stop();
  core = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function world(opts: { hosts?: SshHost[]; remote?: MachineId[]; setting?: Record<MachineId, boolean>; deps?: Partial<ConstructorParameters<typeof Core>[0]> } = {}) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-m-'));
  const local = fakeRunner('local');
  const made = new Map<MachineId, Fake>();
  const connect = (h: MachineId): Fake => {
    const r = fakeRunner(h);
    made.set(h, r);
    return r;
  };
  const runners = new Map<MachineId, CommandRunner>([['local', local], ...(opts.remote ?? []).map((h) => [h, connect(h)] as [MachineId, CommandRunner])]);
  const repo = new Repo(openDb(':memory:'));
  const settings = tempSettings(tmp);
  if (opts.setting) settings.update({ hosts: opts.setting });
  const copied: string[] = [];
  core = new Core({
    repo,
    settings,
    runners,
    sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => 'x' }),
    classifier: { status: () => 'rules-only' },
    pollMs: 25,
    backoffMs: [60_000], // no retry during a test: only checkMachine probes again
    now: Date.now,
    projectsDir: tmp,
    pageTitle: async () => null,
    hosts: opts.hosts,
    connect,
    copy: (t) => copied.push(t),
    ...opts.deps
  });
  const c = core;
  return {
    core: c,
    repo,
    local,
    runners,
    made,
    copied,
    settings,
    machine: (id: MachineId) => c.snapshot().machines.find((m) => m.id === id),
    machineAsk: (id: MachineId) => c.snapshot().asks.find((a) => a.kind === 'machine' && a.machine === id)
  };
}

describe('the machine ask (spec 6.4, 6.8)', () => {
  test('a signed-out machine becomes a blocked machine ask with no session', async () => {
    const w = world({ remote: ['cutlass'] });
    w.made.get('cutlass')!.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => w.machine('cutlass')?.state === 'signed-out');
    expect(w.machineAsk('cutlass')).toMatchObject({
      kind: 'machine', machine: 'cutlass', sessionId: null, blocked: true, state: 'open',
      question: 'AWS sign-in expired. Sign in so the app can read and reply to sessions there again.'
    });
  });

  // remote.int flaked with three notifications for one sign-out: under load a probe timed out (exit 124, nothing on
  // stderr), which read as unreachable, and the next probe read signed-out again.
  test('one outage is one notification per problem: a probe that times out, or a blip, while signed out adds none', async () => {
    const w = world({ remote: ['cutlass'] });
    const notes: string[] = [];
    w.core.on('notify', (n) => { if (n.event === 'machine') notes.push(n.body); });
    const cut = w.made.get('cutlass')!;
    cut.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => w.machine('cutlass')?.state === 'signed-out');
    cut.probe = { code: 124, stdout: '', stderr: '' }; // our own 15 s timeout
    await w.core.api.checkMachine('cutlass');
    expect(w.machine('cutlass')?.state, 'a probe that never answered says nothing about the sign-in').toBe('signed-out');
    cut.probe = { code: 255, stdout: '', stderr: 'ssh: connect to host cutlass port 22: Operation timed out' };
    await w.core.api.checkMachine('cutlass');
    expect(w.machine('cutlass')?.state).toBe('unreachable');
    cut.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.api.checkMachine('cutlass');
    expect(notes).toEqual(['AWS sign-in expired.', 'No answer. The instance may be stopped.']);

    cut.probe = { code: 0, stdout: '', stderr: '' }; // back: the next outage tells you again
    await w.core.api.checkMachine('cutlass');
    cut.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.api.checkMachine('cutlass');
    expect(notes).toHaveLength(3);
  });

  test("the signed-out notification names the machine's own profile, or none", async () => {
    const w = world({ remote: ['cutlass', 'bare'], hosts: [{ host: 'cutlass', defaultEnabled: true, awsProfile: 'dev-profile' }, { host: 'bare', defaultEnabled: true }] });
    const bodies = new Map<string, string>();
    w.core.on('notify', (n) => { if (n.event === 'machine') bodies.set(n.title, n.body); });
    w.made.get('cutlass')!.probe = { code: 255, stdout: '', stderr: EXPIRED };
    w.made.get('bare')!.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => bodies.size === 2);
    expect(bodies.get('cutlass')).toBe('AWS sign-in for profile dev-profile expired.');
    expect(bodies.get('bare')).toBe('AWS sign-in expired.');
  });

  test('checkMachine probes at once: still signed out keeps the ask; connected closes it and polls the machine', async () => {
    const w = world({ remote: ['cutlass'] });
    const r = w.made.get('cutlass')!;
    r.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => w.machineAsk('cutlass'));
    const probes = () => r.calls.filter((c) => c[0] === 'true').length;
    const before = probes();

    expect(await w.core.api.checkMachine('cutlass')).toBe('signed-out');
    expect(probes()).toBe(before + 1);
    expect(w.machineAsk('cutlass')?.state).toBe('open');

    r.probe = ok();
    expect(await w.core.api.checkMachine('cutlass')).toBe('connected');
    expect(w.machineAsk('cutlass')?.state).not.toBe('open');
    expect(w.machine('cutlass')?.state).toBe('connected');
    await until(() => r.calls.some(isPoll));
  });

  test('checkMachine on an unknown or local machine answers its state without probing', async () => {
    const w = world();
    await w.core.start();
    expect(await w.core.api.checkMachine('local')).toBe('connected');
    expect(await w.core.api.checkMachine('nowhere')).toBe('unreachable');
  });
});

describe('a machine whose sessions cannot be listed (final review Minor)', () => {
  test("claude missing from a remote's PATH puts its error text on the machine, and a working poll clears it", async () => {
    const w = world({ remote: ['cutlass'] });
    const r = w.made.get('cutlass')!;
    r.listed = { code: 0, stdout: ['', '', '', ''].map((out, i) => `${out}\n--switchboard-exit ${i ? 0 : 127}\n`).join(''), stderr: 'bash: line 1: claude: command not found\n' };
    await w.core.start();
    await until(() => w.machine('cutlass')?.problem);
    expect(w.machine('cutlass')).toMatchObject({ state: 'connected', problem: 'bash: line 1: claude: command not found' });
    r.listed = NONE;
    await until(() => w.machine('cutlass') && !w.machine('cutlass')!.problem);
    expect(w.machine('cutlass')?.state).toBe('connected');
  });
});

describe('signIn (spec 6.8)', () => {
  test("'run' signs in with the machine's profile on this Mac, then checks the machine", async () => {
    const logins: string[] = [];
    const w = world({ remote: ['cutlass'], hosts: [{ host: 'cutlass', defaultEnabled: true, awsProfile: 'dev-profile' }], deps: { ssoLogin: async (p) => void logins.push(p) } });
    const r = w.made.get('cutlass')!;
    r.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => w.machineAsk('cutlass'));
    r.probe = ok();
    await w.core.api.signIn('cutlass', 'run');
    expect(logins).toEqual(['dev-profile']);
    expect(w.machineAsk('cutlass')?.state).not.toBe('open');
    expect(w.core.snapshot().awsSignIn).toEqual({ profile: 'dev-profile', state: 'done', reconnected: ['cutlass'], classifier: false });
    expect(w.copied).toEqual([]);
  });

  test("'copy' copies the command with the machine's profile", async () => {
    const w = world({ remote: ['cutlass'], hosts: [{ host: 'cutlass', defaultEnabled: true, awsProfile: 'dev-profile' }] });
    await w.core.start();
    await w.core.api.signIn('cutlass', 'copy');
    expect(w.copied).toEqual(['aws sso login --profile dev-profile']);
    expect(w.local.calls.some((c) => c[0] === 'aws')).toBe(false);
  });
});

// aws spec 3: one sign-in, its progress, what it fixes, and Bedrock's expiry.
describe('AWS sign-in (aws spec 3)', () => {
  const HOSTS = [
    { host: 'cutlass', defaultEnabled: true, awsProfile: 'stretch' },
    { host: 'gpu', defaultEnabled: true, awsProfile: 'stretch-gpu' },
    { host: 'other', defaultEnabled: true, awsProfile: 'elsewhere' }
  ];
  const expiredBedrock = () => {
    let expired = true;
    const resets: number[] = [];
    return {
      resets,
      classifier: {
        status: () => 'rules-only' as const,
        auth: () => ({ using: 'profile' as const, profile: 'bedrock', fromClaude: false, ...(expired && { expired: true }) }),
        reset: () => { resets.push(1); expired = false; }
      }
    };
  };

  test('shows the code and page while it runs; afterwards every signed-out machine is checked and Bedrock reset', async () => {
    let finish!: () => void;
    const b = expiredBedrock(), opened: string[] = [];
    const w = world({
      remote: ['cutlass', 'gpu', 'other'], hosts: HOSTS,
      deps: {
        classifier: b.classifier, openUrl: (u) => void opened.push(u),
        ssoLogin: (_p, o) => new Promise<void>((res) => { o.onOutput({ code: 'KQWP-RTZD', url: 'https://device.sso.us-west-2.amazonaws.com/' }); finish = res; })
      }
    });
    for (const h of ['cutlass', 'gpu', 'other']) w.made.get(h)!.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => ['cutlass', 'gpu', 'other'].every((h) => w.machine(h)?.state === 'signed-out'));
    const done = w.core.api.signIn('cutlass', 'run');
    await until(() => w.core.snapshot().awsSignIn?.code);
    expect(w.core.snapshot().awsSignIn).toEqual({ profile: 'stretch', state: 'running', code: 'KQWP-RTZD', page: true });
    expect(JSON.stringify(w.core.snapshot())).not.toContain('device.sso'); // the page stays in main
    await w.core.api.signInPage('open');
    expect(opened).toEqual(['https://device.sso.us-west-2.amazonaws.com/']);
    w.made.get('cutlass')!.probe = ok();
    w.made.get('gpu')!.probe = ok(); // the same SSO session: fixed by the same sign-in
    finish();
    await done;
    expect(w.core.snapshot().awsSignIn).toEqual({ profile: 'stretch', state: 'done', reconnected: ['cutlass', 'gpu'], classifier: true });
    expect(w.machine('other')?.state).toBe('signed-out');
    expect(b.resets).toEqual([1]);
  });

  test('a failure is shown and rejects; Cancel aborts it', async () => {
    const w = world({
      remote: ['cutlass'], hosts: HOSTS.slice(0, 1),
      deps: { ssoLogin: (_p, o) => new Promise<void>((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('Cancelled.')))) }
    });
    await w.core.start();
    const run = w.core.api.signIn('cutlass', 'run');
    await until(() => w.core.snapshot().awsSignIn?.state === 'running');
    await expect(w.core.api.signIn('gpu-is-not-here', 'run')).rejects.toThrow();
    await w.core.api.signInPage('cancel');
    await expect(run).rejects.toThrow('Cancelled.');
    expect(w.core.snapshot().awsSignIn).toEqual({ profile: 'stretch', state: 'failed', error: 'Cancelled.' });
  });

  test('one at a time: the same profile waits on the running one, another is refused', async () => {
    let finish!: () => void, n = 0;
    const w = world({
      remote: ['cutlass', 'other'], hosts: [HOSTS[0], HOSTS[2]],
      deps: { ssoLogin: () => new Promise<void>((res) => { n++; finish = res; }) }
    });
    await w.core.start();
    const a = w.core.api.signIn('cutlass', 'run');
    await until(() => n === 1);
    const again = w.core.api.signIn('cutlass', 'run');
    await expect(w.core.api.signIn('other', 'run')).rejects.toThrow('Another AWS sign-in is running.');
    finish();
    await Promise.all([a, again]);
    expect(n).toBe(1);
  });

  test("'setup' opens the terminal running aws configure sso for the profile", async () => {
    const w = world({ remote: ['cutlass'], hosts: HOSTS.slice(0, 1), deps: { appInstalled: () => false } });
    await w.core.start();
    await w.core.api.signIn('cutlass', 'setup');
    const call = w.local.calls.find((c) => c[0] === 'osascript');
    expect(call?.at(-1)).toBe("aws 'configure' 'sso' '--profile' 'stretch'");
  });

  test('bedrockSignIn signs in with Bedrock\'s profile; Bedrock expiring notifies', async () => {
    const b = expiredBedrock(), logins: string[] = [], notes: string[] = [];
    const w = world({ deps: { classifier: b.classifier, ssoLogin: async (p) => void logins.push(p) } });
    w.core.on('notify', (n) => notes.push(`${n.title}: ${n.body}`));
    await w.core.start();
    w.core.bedrockSignInNeeded('bedrock');
    expect(notes).toEqual(['Ask detection: AWS sign-in for profile bedrock expired. Asks are found by rules only until you sign in.']);
    await w.core.api.bedrockSignIn('run');
    expect(logins).toEqual(['bedrock']);
    expect(b.resets).toEqual([1]);
  });

  test('awsPlan: the CLI, the profile, its session, and what else the sign-in covers', async () => {
    const b = expiredBedrock();
    const w = world({ remote: ['cutlass', 'gpu', 'other'], hosts: HOSTS, deps: { classifier: b.classifier } });
    const sessions: Record<string, string> = { stretch: 'acme', 'stretch-gpu': 'acme', bedrock: 'acme', elsewhere: 'beta' };
    w.local.run = async (argv) => {
      w.local.calls.push(argv);
      if (argv.join(' ') === 'aws configure list-profiles') return ok('stretch\nstretch-gpu\nbedrock\nelsewhere\n');
      if (argv.slice(0, 4).join(' ') === 'aws configure get sso_session') return sessions[argv[5]] ? ok(`${sessions[argv[5]]}\n`) : { code: 1, stdout: '', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    for (const h of ['cutlass', 'gpu', 'other']) w.made.get(h)!.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.start();
    await until(() => ['cutlass', 'gpu', 'other'].every((h) => w.machine(h)?.state === 'signed-out'));
    expect(await w.core.api.awsPlan({ machine: 'cutlass' })).toEqual({ profile: 'stretch', cli: true, exists: true, session: 'acme', covers: ['gpu', 'ask detection'] });
    expect(await w.core.api.awsPlan({ bedrock: true })).toEqual({ profile: 'bedrock', cli: true, exists: true, session: 'acme', covers: ['cutlass', 'gpu'] });
    sessions.stretch = '';
    w.local.run = async () => ({ code: 127, stdout: '', stderr: 'aws: command not found' });
    expect(await w.core.api.awsPlan({ machine: 'cutlass' })).toEqual({ profile: 'stretch', cli: false, exists: false, session: null, covers: [] });
  });
});

describe('host toggles (spec 6.8)', () => {
  const HOSTS = [
    { host: 'cutlass', defaultEnabled: true },
    { host: 'ftp.example.com', defaultEnabled: false }
  ];

  test('every host is in the snapshot; one that is off has enabled false and no connection', async () => {
    const w = world({ hosts: HOSTS });
    await w.core.start();
    expect(w.machine('cutlass')).toMatchObject({ enabled: true });
    expect(w.machine('ftp.example.com')).toMatchObject({ enabled: false });
    expect(w.runners.has('ftp.example.com')).toBe(false);
    expect(w.made.has('ftp.example.com')).toBe(false);
  });

  test("a machine carries its host's cloud, AWS profile and region, whether on or off", async () => {
    const w = world({
      hosts: [
        { host: 'cutlass', defaultEnabled: true, cloud: 'aws', awsProfile: 'stretch', awsRegion: 'us-east-1' },
        { host: 'gce', defaultEnabled: false, cloud: 'gcp' },
        { host: 'ftp.example.com', defaultEnabled: true }
      ]
    });
    await w.core.start();
    expect(w.machine('cutlass')).toMatchObject({ enabled: true, cloud: 'aws', awsProfile: 'stretch', awsRegion: 'us-east-1' });
    expect(w.machine('gce')).toMatchObject({ enabled: false, cloud: 'gcp' });
    expect(w.machine('ftp.example.com')?.cloud).toBeUndefined();
  });

  test('the Settings value wins over the default', async () => {
    const w = world({ hosts: HOSTS, setting: { cutlass: false, 'ftp.example.com': true } });
    await w.core.start();
    expect(w.machine('cutlass')?.enabled).toBe(false);
    expect(w.machine('ftp.example.com')?.enabled).toBe(true);
  });

  test('turning hosts on and off applies without a restart', async () => {
    const w = world({ hosts: HOSTS });
    await w.core.start();

    await w.core.api.updateSettings({ hosts: { 'ftp.example.com': true } });
    expect(w.machine('ftp.example.com')?.enabled).toBe(true);
    await until(() => w.made.get('ftp.example.com')?.calls.some((c) => c[0] === 'true'));
    await until(() => w.machine('ftp.example.com')?.state === 'connected');

    const cut = w.made.get('cutlass')!;
    cut.probe = { code: 255, stdout: '', stderr: EXPIRED };
    await w.core.api.checkMachine('cutlass');
    expect(w.machineAsk('cutlass')?.state).toBe('open');
    await w.core.api.updateSettings({ hosts: { cutlass: false } });
    expect(w.machine('cutlass')?.enabled).toBe(false);
    expect(w.runners.has('cutlass')).toBe(false);
    expect(w.machineAsk('cutlass')?.state, 'a host turned off has nothing to sign in to').not.toBe('open');
    const n = cut.calls.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(cut.calls.length, 'nothing more runs on a host turned off').toBe(n);
  });

  test('a host turned off in settings.json by hand stops at once, and turned on there starts again', async () => {
    const w = world({ hosts: HOSTS });
    await w.core.start();
    const file = path.join(tmp, 'User', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ "hosts": { "cutlass": false, "ftp.example.com": true } }');
    w.settings.load();
    w.core.settingsChanged(); // what the SettingsStore's watcher calls
    expect(w.machine('cutlass')?.enabled).toBe(false);
    expect(w.runners.has('cutlass')).toBe(false);
    await until(() => w.machine('ftp.example.com')?.state === 'connected');
  });
});

// Review I2: quitting gives Core.stop() STOP_MS. A poll stuck on ssh must not keep the master (and its plugin) up.
// MOCK: the SshRunner's local runner stands in for ssh: the probe answers, `-O check` answers once the master (its one
// stream) runs, and every other command hangs, as a call to an unreachable host does.
test('stopping ends the ssh master at once, even while a poll is stuck on ssh', async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-core-q-'));
  let master: 'none' | 'running' | 'stopped' = 'none', stuck = 0;
  const ssh: CommandRunner = {
    machine: 'local',
    run: (argv) => {
      if (argv.includes('-O')) return Promise.resolve({ code: master === 'running' ? 0 : 255, stdout: '', stderr: '' });
      if (argv.at(-1) === 'true') return Promise.resolve(ok()); // the probe
      stuck++;
      return new Promise<RunResult>(() => {}); // stuck
    },
    stream: () => ((master = 'running'), { stop: () => void (master = 'stopped'), done: new Promise<never>(() => {}) })
  };
  const remote = new SshRunner({ host: 'stuck', controlDir: '/sb-quit', local: ssh });
  const local = fakeRunner('local');
  const runners = new Map<MachineId, CommandRunner>([['local', local], ['stuck', remote]]);
  core = new Core({
    repo: new Repo(openDb(':memory:')), settings: tempSettings(tmp), runners,
    sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => 'x' }), classifier: { status: () => 'rules-only' },
    pollMs: 25, backoffMs: [60_000], now: Date.now, projectsDir: tmp, pageTitle: async () => null
  });
  await core.start();
  await until(() => master === 'running' && stuck > 0); // the session poll is stuck on ssh
  const stopping = core.stop();
  expect(master, 'before stop() has waited on anything').toBe('stopped');
  await stopping;
  core = null;
});
