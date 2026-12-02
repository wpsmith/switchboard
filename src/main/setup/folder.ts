// Where Setup puts commands (setup spec 3.4): a bin folder on PATH the user can write, never Homebrew's. With none,
// the Command folder row makes ~/.local/bin one, with a marked line in the shell's rc file.
import fs from 'node:fs';
import path from 'node:path';
import { writable } from '../cli/install';

const MARK = '# added by Switchboard';
export const PATH_LINE = `export PATH="$HOME/.local/bin:$PATH" ${MARK}`;

/** The first of `cliBinDirs` (app-paths.ts) that isn't /opt/homebrew/bin, is on `pathEnv` and is writable. */
export function toolDir(cliBinDirs: string[], pathEnv = process.env.PATH ?? ''): string | null {
  const on = new Set(pathEnv.split(':'));
  return cliBinDirs.find((d) => d !== '/opt/homebrew/bin' && on.has(d) && writable(d)) ?? null;
}

/**
 * The file the login shell reads that the line goes in: zsh's .zshrc ($ZDOTDIR's when set); for bash the first of
 * .bash_profile, .bash_login, .profile that exists, as a login bash reads only that one (a new .bash_profile would hide
 * a .profile). Any other shell: null, as its file isn't one Setup can tell.
 */
export function rcFile(shell: string, home: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = path.basename(shell);
  if (name === 'zsh') return path.join(env.ZDOTDIR || home, '.zshrc');
  if (name !== 'bash') return null;
  const files = ['.bash_profile', '.bash_login', '.profile'].map((f) => path.join(home, f));
  return files.find((f) => fs.existsSync(f)) ?? files[0];
}

/**
 * The Command folder row's install: makes ~/.local/bin and appends PATH_LINE to the rc file, backed up first to
 * <dataDir>/setup/backups/<name>-<ms>. A file with a marked line already isn't changed. Then `env.PATH` (main's)
 * gets the folder in front, so the next check finds it.
 */
export function addPathLine(o: { home: string; shell: string; dataDir: string; env?: NodeJS.ProcessEnv; now?: () => number }): { file: string; line: string; added: boolean } {
  const env = o.env ?? process.env;
  const file = rcFile(o.shell, o.home, env);
  if (!file) throw new Error(`Switchboard can't add the line for ${path.basename(o.shell)}. Add it to your shell's startup file yourself: ${PATH_LINE}`);
  const bin = path.join(o.home, '.local/bin');
  fs.mkdirSync(bin, { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const added = !text?.split('\n').some((l) => l.includes(MARK));
  if (added) {
    if (text !== null) {
      const backups = path.join(o.dataDir, 'setup/backups');
      fs.mkdirSync(backups, { recursive: true });
      fs.copyFileSync(file, path.join(backups, `${path.basename(file)}-${(o.now ?? Date.now)()}`));
    }
    fs.appendFileSync(file, `\n${PATH_LINE}\n`);
  }
  const parts = (env.PATH ?? '').split(':').filter(Boolean);
  if (!parts.includes(bin)) env.PATH = [bin, ...parts].join(':');
  return { file, line: PATH_LINE, added };
}
