// Private tmux servers for tests: names that carry the owning pid, teardown that leaves no socket behind, and a sweep
// (vitest int + playwright globalSetup) that clears what crashed runs left. Only test prefixes are touched, never
// `default`, cc-* or anything else, and never a server whose owning test process is still alive.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const TMUX_DIR = path.join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid!()}`);
const PREFIXES = ['switchboard-test-', 'switchboard-accept-'];

/** `<prefix><pid>-<rand>`: the sweep reads the pid to tell a crashed run's server from a running one's. */
export const tmuxSocket = (prefix: string) => `${prefix}${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

/** Kills the server and removes its socket file, which tmux leaves behind. */
export async function killTmux(sock: string): Promise<void> {
  await run('tmux', ['-L', sock, '-f', '/dev/null', 'kill-server']).catch(() => {});
  fs.rmSync(path.join(TMUX_DIR, sock), { force: true });
}

const listening = (file: string) => new Promise<boolean>((resolve) => {
  const c = net.createConnection(file);
  c.once('connect', () => { c.destroy(); resolve(true); });
  c.once('error', () => resolve(false));
});

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

/**
 * A socket with no server is removed. A live server is killed only if its name carries a pid that's no longer running;
 * one without a pid (older naming) or with a live owner is left alone. Returns the names it cleared.
 */
export async function sweepTmux(): Promise<string[]> {
  const names = fs.existsSync(TMUX_DIR) ? fs.readdirSync(TMUX_DIR).filter((n) => PREFIXES.some((p) => n.startsWith(p))) : [];
  const cleared: string[] = [];
  for (const n of names) {
    const file = path.join(TMUX_DIR, n);
    if (!(await listening(file))) { fs.rmSync(file, { force: true }); cleared.push(n); continue; }
    const pid = Number(/^switchboard-(?:test|accept)-(\d+)-/.exec(n)?.[1]);
    if (pid && !alive(pid)) { await killTmux(n); cleared.push(n); }
  }
  return cleared;
}

export default async function setup(): Promise<void> {
  await sweepTmux();
}
