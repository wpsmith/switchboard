// A local port forwarded to a port on the remote machine, over its shared connection (spec 6.7).
import net from 'node:net';
import type { SshRunner } from '../exec/ssh';

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** `ssh -O forward -L <free>:127.0.0.1:<remotePort>` on the control master; close() cancels it. */
export async function openTunnel(runner: SshRunner, remotePort = 4387): Promise<{ localPort: number; close(): Promise<void> }> {
  // -O needs a running master; any command through the runner starts one (SshRunner.connected).
  const up = await runner.run(['true'], { timeoutMs: 15_000 });
  if (up.code !== 0) throw new Error(`ssh to ${runner.machine} failed: ${up.stderr.trim()}`);
  // ponytail: the free port could be taken between here and ssh's bind; ssh then fails and the next open retries.
  const localPort = await freePort();
  const spec = `${localPort}:127.0.0.1:${remotePort}`;
  const r = await runner.control(['-O', 'forward', '-L', spec]);
  if (r.code !== 0) throw new Error(`ssh -O forward failed: ${r.stderr.trim()}`);
  return {
    localPort,
    close: async () => void (await runner.control(['-O', 'cancel', '-L', spec]))
  };
}
