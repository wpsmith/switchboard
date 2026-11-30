// SshRunner against a real sshd in a Testcontainers container (tests/integration/harness).
// The container also holds the MOCK `claude` and `lavish-axi` stand-ins (spec 7), which these tests don't use.
// MOCK, in the ProxyCommand tests only: a stub `aws` and `session-manager-plugin` stand in for `aws ssm start-session`.
// As the real pair does, the stub aws starts the plugin and waits, and the plugin relays to sshd and then lives on.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SshRunner, sshBaseArgs } from '../../src/main/exec/ssh';
import { startHarness } from './harness/container';

type Harness = Awaited<ReturnType<typeof startHarness>>;

describe('SshRunner over the harness', () => {
  let h: Harness;
  // /tmp, not os.tmpdir(): macOS caps unix socket paths at 104 bytes.
  const controlDir = fs.mkdtempSync('/tmp/sb-ctl-');

  beforeAll(async () => {
    h = await startHarness();
  }, 300_000);

  afterAll(async () => {
    SshRunner.closeAll();
    await h?.stop();
    fs.rmSync(controlDir, { recursive: true, force: true });
  });

  test('runs a command on the remote', async () => {
    const r = await new SshRunner({ host: h.host, controlDir, configFile: h.configFile }).run(['uname']);
    expect(r.stderr).toBe('');
    expect(r).toMatchObject({ code: 0, stdout: 'Linux\n' });
  });

  test('a second run reuses the control socket', async () => {
    const runner = new SshRunner({ host: h.host, controlDir, configFile: h.configFile });
    expect((await runner.run(['true'])).code).toBe(0);
    expect((await runner.run(['true'])).code).toBe(0);
    const sockets = fs.readdirSync(controlDir).filter((f) => fs.statSync(path.join(controlDir, f)).isSocket());
    expect(sockets).toHaveLength(1);
  });

  // remote-channels flaked on this: with no master yet, each ssh call tries to become it, and the losers say
  // "ControlSocket ... already exists, disabling multiplexing" and connect on their own. It's a race, so four cold starts.
  test('calls made at once with no master yet share one connection: none falls back to its own', async () => {
    for (let round = 0; round < 4; round++) {
      const dir = fs.mkdtempSync('/tmp/sb-ctl-');
      const runner = new SshRunner({ host: h.host, controlDir: dir, configFile: h.configFile });
      try {
        const rs = await Promise.all(Array.from({ length: 8 }, () => runner.run(['sleep', '0.3'])));
        expect(rs.map((r) => r.code), `round ${round}`).toEqual(Array(8).fill(0));
        expect(rs.map((r) => r.stderr).filter(Boolean), `round ${round}`).toEqual([]);
      } finally {
        await runner.control(['-O', 'exit']);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('a host that asks for a password fails fast instead of hanging (Review Focus 4)', async () => {
    const pwDir = fs.mkdtempSync('/tmp/sb-ctl-');
    try {
      const t0 = Date.now();
      const r = await new SshRunner({ host: `pw@${h.host}`, controlDir: pwDir, configFile: h.configFile }).run(['true']);
      expect(r.code).not.toBe(0);
      expect(r.stderr).toContain('Permission denied');
      expect(Date.now() - t0).toBeLessThan(15_000);
    } finally {
      fs.rmSync(pwDir, { recursive: true, force: true });
    }
  });

  test('the stub claude and lavish-axi are installed with STUB_STATE=~/.fake', async () => {
    const r = await new SshRunner({ host: h.host, controlDir, configFile: h.configFile }).run(['sh', '-c', 'echo "$STUB_STATE"; command -v claude; command -v lavish-axi']);
    expect(r.stdout).toBe('/home/dev/.fake\n/usr/local/bin/claude\n/usr/local/bin/lavish-axi\n');
    expect(await h.exec(['claude', 'agents', '--json'])).toBe('[]\n');
  });

  // 185 session-manager-plugin processes were found orphaned under launchd: ssh hangs up only its ProxyCommand.
  describe('through a ProxyCommand, as SSM hosts are reached', () => {
    const stubs = fs.mkdtempSync('/tmp/sb-px-');
    let cfg = '';
    const left = () =>
      execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(stubs));
    const none = (timeout = 30_000) => vi.waitFor(() => expect(left()).toEqual([]), { timeout, interval: 200 });
    const pids = () => left().map((l) => l.trim().split(/\s+/)[0]);
    // ConnectTimeout counts the ProxyCommand's start, and on a loaded Mac each exec of a script just written can take
    // 10 s (0.65.0's gate: these tests passed only on retry at load 40-150). 60 s leaves room; nothing here times connects.
    const SLOW = 60;
    const runner = (o: { master?: boolean; configFile?: string; controlDir?: string } = {}) =>
      new SshRunner({ host: 'proxied', controlDir: fs.mkdtempSync('/tmp/sb-ctl-'), configFile: cfg, connectTimeoutS: SLOW, ...o });

    beforeAll(() => {
      fs.writeFileSync(path.join(stubs, 'aws'), `#!/bin/sh\nexec 3<&0\n"${stubs}/session-manager-plugin" "$@" <&3 &\nwait\n`, { mode: 0o755 });
      fs.writeFileSync(path.join(stubs, 'session-manager-plugin'), '#!/bin/sh\nnc 127.0.0.1 "$2"\nsleep 3600\n', { mode: 0o755 });
      cfg = path.join(stubs, 'ssh_config');
      const own = fs.readFileSync(h.configFile, 'utf8').replace(`Host ${h.host}`, 'Host proxied');
      fs.writeFileSync(cfg, own.replace(/(\n  HostName .*\n)/, `$1  ProxyCommand ${stubs}/aws %h %p\n`));
    });
    afterAll(() => {
      spawnSync('pkill', ['-f', stubs]); // whatever a failed test left
      fs.rmSync(stubs, { recursive: true, force: true });
    });

    test('the master and its proxy run while the host is on, and end with it', async () => {
      const r = runner();
      expect(await r.run(['echo', 'hi'])).toMatchObject({ code: 0, stdout: 'hi\n' });
      expect((await r.run(['true'])).code).toBe(0);
      expect(left().length, 'one proxy, the master\'s').toBeGreaterThan(0);
      await r.close();
      await none();
    }, 240_000);

    // Review C1: a `Host *` ControlPersist line in ~/.ssh/config must not fork the master away from its group.
    test('with ControlPersist yes in the ssh config, the master still runs here and ends with the host', async () => {
      const persist = path.join(stubs, 'ssh_config_persist');
      fs.writeFileSync(persist, fs.readFileSync(cfg, 'utf8') + '\nHost *\n  ControlPersist yes\n');
      const r = runner({ configFile: persist });
      expect(await r.run(['echo', 'hi'])).toMatchObject({ code: 0, stdout: 'hi\n' });
      await r.close();
      await none();
    }, 240_000);

    // Review M2: a crash leaves a master, with its proxy, that the next start has to end.
    test('a master a crash left behind ends with its proxy when the next one starts', async () => {
      const dir = fs.mkdtempSync('/tmp/sb-ctl-');
      // The master as SshRunner runs it, but with no app left to end it: the app crashed.
      const base = sshBaseArgs({ host: 'proxied', controlDir: dir, configFile: cfg, connectTimeoutS: SLOW });
      spawn('ssh', ['-o', 'ControlMaster=auto', '-o', 'ControlPersist=no', '-N', ...base], { detached: true, stdio: 'ignore' }).unref();
      const check = runner({ controlDir: dir, master: false });
      await vi.waitFor(async () => expect((await check.control(['-O', 'check'])).code).toBe(0), { timeout: 90_000, interval: 250 });
      const before = pids();
      expect(before.length).toBeGreaterThan(0);
      const next = runner({ controlDir: dir });
      expect(await next.run(['echo', 'again'])).toMatchObject({ code: 0, stdout: 'again\n' });
      await vi.waitFor(() => expect(pids().filter((p) => before.includes(p)), 'the crashed master and its proxy').toEqual([]), { timeout: 30_000, interval: 200 });
      await next.close();
      await none();
    }, 240_000);

    // Review I3: SIGKILL (endGroup's second signal, a force quit) leaves the master's socket file behind.
    test('a master killed with SIGKILL leaves its socket, and the next call still connects', async () => {
      const dir = fs.mkdtempSync('/tmp/sb-ctl-');
      const r = runner({ controlDir: dir });
      expect((await r.run(['true'])).code).toBe(0);
      const pid = Number(/pid=(\d+)/.exec((await r.control(['-O', 'check'])).stderr)?.[1]);
      expect(pid).toBeGreaterThan(1);
      process.kill(-pid, 'SIGKILL');
      await none();
      expect(fs.readdirSync(dir), 'the stale socket').toHaveLength(1);
      await new Promise((r) => setTimeout(r, 1000)); // the runner has seen its master end
      expect(await r.run(['echo', 'past it'])).toMatchObject({ code: 0, stdout: 'past it\n' });
      expect((await r.control(['-O', 'check'])).code, 'a new master listens on that path').toBe(0);
      await r.close();
      await none();
    }, 240_000);

    // Review M4: a master whose connection drops ends with its proxy, and the next call starts another.
    test('a dropped connection ends its master and proxy; the next call connects again', async () => {
      const r = runner();
      expect((await r.run(['true'])).code).toBe(0);
      const port = /\n  Port (\d+)/.exec(fs.readFileSync(cfg, 'utf8'))![1];
      // The SSM session goes: aws, the plugin and its relay. The master reads its end at once (no ServerAlive wait).
      spawnSync('pkill', ['-f', `nc 127.0.0.1 ${port}`]);
      spawnSync('pkill', ['-f', stubs]);
      await none();
      expect(await r.run(['echo', 'back'])).toMatchObject({ code: 0, stdout: 'back\n' });
      await r.close();
      await none();
    }, 240_000);

    test('probes with no master, and a call that times out, leave no proxy behind', async () => {
      const p = runner({ master: false });
      for (let i = 0; i < 3; i++) {
        const r = await p.run(['true'], { timeoutMs: 120_000 });
        expect(r.code, r.stderr).toBe(0);
      }
      await none();
      expect((await p.run(['sleep', '30'], { timeoutMs: 2000 })).code).toBe(124);
      await none();
    }, 480_000);
  });
});
