import { spawn } from 'node:child_process';

const FALLBACK = (home: string): string[] => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];
const SHELL_MS = 5_000;

/** The login shell's PATH (or, without one, Homebrew, /usr/local/bin and ~/.local/bin) in front of `current`, each entry once. */
export function mergePath(login: string | null, current: string | undefined, home: string): string {
  const front = login ? login.split(':') : FALLBACK(home);
  return [...new Set([...front, ...(current ?? '').split(':')].filter(Boolean))].join(':');
}

/**
 * The PATH an interactive login shell sets up, or null if the shell fails or takes over `ms`.
 * Bounded by its own timer: an interactive zsh can ignore SIGTERM, and a child it started can hold the pipe open.
 */
export function loginPath(shell = process.env.SHELL || '/bin/zsh', ms = SHELL_MS): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(shell, ['-ilc', 'printf %s "$PATH"'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy(); // a grandchild may still hold the other end
      resolve(null);
    }, ms);
    child.stdout.on('data', (d: Buffer) => (out += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // An rc file may print a greeting first; the PATH is the last line.
      const path = (out.split('\n').pop() ?? '').trim();
      resolve(code === 0 && path.startsWith('/') ? path : null);
    });
  });
}
