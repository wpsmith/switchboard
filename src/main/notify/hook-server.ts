import { createServer, type Server, type Socket } from 'net';
import { unlink } from 'fs/promises';
import type { HookMessage } from '../../shared/types.js';

export interface HookServer {
  close(): Promise<void>;
}

export async function startHookServer(
  sockPath: string,
  onMessage: (msg: HookMessage) => void
): Promise<HookServer> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = '';

    socket.on('data', (data) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.trim()) {
          try {
            const msg = JSON.parse(line) as HookMessage;
            onMessage(msg);
          } catch (err) {
            console.error('Failed to parse hook message:', err);
          }
        }
      }
    });

    socket.on('error', (err) => {
      console.error('Hook socket error:', err);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(sockPath, () => resolve());
    server.on('error', reject);
  });

  return {
    async close() {
      await new Promise<void>((resolve, reject) => {
        // server.close() waits for every connection to end; a hook that never hangs up must not hold up quitting.
        for (const s of sockets) s.destroy();
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      try {
        await unlink(sockPath);
      } catch {
        // Socket file might already be gone
      }
    }
  };
}
