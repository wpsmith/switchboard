import { spawn } from 'node:child_process';

const FALLBACK = (home: string): string[] => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];
const SHELL_MS = 5_000;

/** The login shell's PATH (or, without one, Homebrew, /usr/local/bin and ~/.local/bin) in front of `current`, each entry once. */
export function mergePath(login: string | null, current: string | undefined, home: string): string {
  const front = login ? login.split(':') : FALLBACK(home);
  return [...new Set([...front, ...(current ?? '').split(':')].filter(Boolean))].join(':');
}

/**
 * The PATH an interactive login shell sets up, or null if the shell fails or outlasts `limit`: a number of ms, or a
 * promise that gives up when it settles (tests use one to choose the moment).
 * Bounded by its own timer: an interactive zsh can ignore SIGTERM, and a child it started can hold the pipe open.
 */
export function loginPath(shell = process.env.SHELL || '/bin/zsh', limit: number | Promise<unknown> = SHELL_MS): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(shell, ['-ilc', 'printf %s "$PATH"'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let over = false;
    const giveUp = (): void => {
      if (over) return;
      over = true;
      child.kill('SIGKILL');
      child.stdout.destroy(); // a grandchild may still hold the other end
      resolve(null);
    };
    const timer = typeof limit === 'number' ? setTimeout(giveUp, limit) : undefined;
    if (typeof limit !== 'number') void limit.then(giveUp, giveUp);
    const finish = (path: string | null): void => {
      clearTimeout(timer);
      over = true;
      resolve(path);
    };
    child.stdout.on('data', (d: Buffer) => (out += d));
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      // An rc file may print a greeting first; the PATH is the last line.
      const path = (out.split('\n').pop() ?? '').trim();
      finish(code === 0 && path.startsWith('/') ? path : null);
    });
  });
}
