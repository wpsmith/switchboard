// openTunnel over a real sshd in a Testcontainers container (tests/integration/harness), on the runner's
// shared connection, to `python3 -m http.server 4387` in the container. No mocks in this file.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import { SshRunner } from '../../src/main/exec/ssh';
import { openTunnel } from '../../src/main/machines/tunnel';
import { startHarness } from './harness/container';

type Harness = Awaited<ReturnType<typeof startHarness>>;

const canListen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

describe('openTunnel over the harness', () => {
  let h: Harness;
  // /tmp, not os.tmpdir(): macOS caps unix socket paths at 104 bytes.
  const controlDir = fs.mkdtempSync('/tmp/sb-ctl-');

  beforeAll(async () => {
    h = await startHarness();
    await h.exec(['sh', '-c', 'cd /tmp && nohup python3 -m http.server 4387 >/dev/null 2>&1 &']);
    const end = Date.now() + 10_000;
    const up = "python3 -c 'import socket; socket.create_connection((\"127.0.0.1\", 4387))' 2>/dev/null && echo up; true";
    while ((await h.exec(['sh', '-c', up])).trim() !== 'up') {
      if (Date.now() > end) throw new Error('http.server did not start in the container');
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 300_000);

  afterAll(async () => {
    if (!h) return;
    const runner = new SshRunner({ host: h.host, controlDir, configFile: h.configFile });
    await runner.control(['-O', 'exit']).catch(() => {});
    await h.stop();
    fs.rmSync(controlDir, { recursive: true, force: true });
  }, 60_000);

  test('fetches the remote port through the tunnel, and close() frees the local port', async () => {
    const runner = new SshRunner({ host: h.host, controlDir, configFile: h.configFile });
    const t = await openTunnel(runner);
    expect(t.localPort).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${t.localPort}/`);
    expect(res.status).toBe(200);
    await res.text();

    await t.close();
    expect(await canListen(t.localPort)).toBe(true);
  }, 60_000); // npm test runs this with vitest's 5 s default, and the first ssh connect can take longer under load
});
