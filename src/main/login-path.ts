import { execFile } from 'node:child_process';

const FALLBACK = (home: string): string[] => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`];
const SHELL_MS = 5_000;

/** The login shell's PATH (or, without one, Homebrew, /usr/local/bin and ~/.local/bin) in front of `current`, each entry once. */
export function mergePath(login: string | null, current: string | undefined, home: string): string {
  const front = login ? login.split(':') : FALLBACK(home);
  return [...new Set([...front, ...(current ?? '').split(':')].filter(Boolean))].join(':');
}

/** The PATH an interactive login shell sets up, or null if the shell fails or takes over SHELL_MS. */
export function loginPath(shell = process.env.SHELL || '/bin/zsh'): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile(shell, ['-ilc', 'printf %s "$PATH"'], { timeout: SHELL_MS }, (err, out) => {
      // An rc file may print a greeting first; the PATH is the last line.
      const path = err ? '' : (out.split('\n').pop() ?? '').trim();
      resolve(path.startsWith('/') ? path : null);
    });
    child.stdin?.end(); // nothing to read, so an rc file that prompts can't hang it
  });
}
