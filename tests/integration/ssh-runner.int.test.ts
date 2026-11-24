// SshRunner against a real sshd in a Testcontainers container (tests/integration/harness).
// No mocks in this file. The container also holds the MOCK `claude` and `lavish-axi` stand-ins
// (spec 7), which these tests don't use.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SshRunner } from '../../src/main/exec/ssh';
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
});
