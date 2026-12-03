// Where Setup puts commands (setup spec 3.4): a bin folder on PATH the user can write, never Homebrew's. With none,
// the Command folder row makes ~/.local/bin one, with a marked line in the shell's rc file.
import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner } from '../../shared/types';
import { writable } from '../cli/install';

const MARK = '# added by Switchboard';
export const PATH_LINE = `export PATH="$HOME/.local/bin:$PATH" ${MARK}`;

/** The first of `cliBinDirs` (app-paths.ts) that isn't /opt/homebrew/bin, is on `pathEnv` and is writable. */
export function toolDir(cliBinDirs: string[], pathEnv = process.env.PATH ?? ''): string | null {
  const on = new Set(pathEnv.split(':'));
  return cliBinDirs.find((d) => d !== '/opt/homebrew/bin' && on.has(d) && writable(d)) ?? null;
}

/** fish's own form, for a conf.d file it reads at every start (fish 3.2+). */
export const FISH_LINE = `fish_add_path -g $HOME/.local/bin ${MARK}`;

/**
 * The file the login shell reads and the line for it. zsh: .zshrc, in $ZDOTDIR when the login shell sets it. bash: the
 * first of .bash_profile, .bash_login, .profile that exists, as a login bash reads only that one (a new .bash_profile
 * would hide a .profile; macOS Terminal never reads .bashrc for a login shell), else .bash_profile. fish: a conf.d file
 * of Switchboard's own. Any other shell: null, as Setup can't tell its file.
 */
export function rcFile(shell: string, home: string, zdotdir?: string): { file: string; line: string } | null {
  const name = path.basename(shell);
  if (name === 'zsh') return { file: path.join(zdotdir || home, '.zshrc'), line: PATH_LINE };
  if (name === 'fish') return { file: path.join(home, '.config/fish/conf.d/switchboard.fish'), line: FISH_LINE };
  if (name !== 'bash') return null;
  const files = ['.bash_profile', '.bash_login', '.profile'].map((f) => path.join(home, f));
  return { file: files.find((f) => fs.existsSync(f)) ?? files[0], line: PATH_LINE };
}

/** The login shell in the user's account record: a GUI app's $SHELL can be stale. Null when dscl doesn't say. */
export async function accountShell(runner: CommandRunner, user: string): Promise<string | null> {
  const r = await runner.run(['dscl', '.', '-read', `/Users/${user}`, 'UserShell'], { timeoutMs: 5_000 });
  const shell = r.code === 0 ? /^UserShell:\s*(\S+)/m.exec(r.stdout)?.[1] : undefined;
  return shell?.startsWith('/') ? shell : null;
}

/**
 * The Command folder row's install: makes ~/.local/bin and appends the shell's line to its file, backed up first to
 * <dataDir>/setup/backups/<name>-<ms>. A file with a marked line already isn't changed. The caller checks a new login
 * shell sees the folder before main's PATH gets it.
 */
export function addPathLine(o: { home: string; shell: string; zdotdir?: string; dataDir: string; now?: () => number }): { file: string; line: string; added: boolean } {
  const rc = rcFile(o.shell, o.home, o.zdotdir);
  if (!rc) throw new Error(`Switchboard can't add the line for ${path.basename(o.shell)}. Add it to your shell's startup file yourself: ${PATH_LINE}`);
  const { file, line } = rc;
  fs.mkdirSync(path.join(o.home, '.local/bin'), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const added = !text?.split('\n').some((l) => l.includes(MARK));
  if (added) {
    if (text !== null) {
      const backups = path.join(o.dataDir, 'setup/backups');
      fs.mkdirSync(backups, { recursive: true });
      fs.copyFileSync(file, path.join(backups, `${path.basename(file)}-${(o.now ?? Date.now)()}`));
    } else fs.mkdirSync(path.dirname(file), { recursive: true }); // fish's conf.d, or a new $ZDOTDIR
    fs.appendFileSync(file, `\n${line}\n`);
  }
  return { file, line, added };
}
