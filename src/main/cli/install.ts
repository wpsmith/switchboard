// Installing the `switchboard` command and its short name (spec 5.5): a link from a bin folder on PATH to the
// script inside the bundle. It never overwrites or shadows anything, and only ever removes its own links.
import fs from 'node:fs';
import path from 'node:path';
import type { Settings } from '../../shared/types';
import { loginShell } from '../login-path';

export const INSTALLED = 'Installed the `switchboard` command.';
const NO_DIR =
  'No folder on your PATH can take the `switchboard` command. Run `mkdir -p ~/.local/bin`, add `export PATH="$HOME/.local/bin:$PATH"` to ~/.zshrc, then Install again.';
/** A link into a Switchboard bundle: the script's place in any bundle, this one or an older one. */
const OURS = /\.app\/Contents\/Resources\/bin\/switchboard$/;
const SHELL_MS = 5_000;
const MARK = '@@switchboard-whatis@@'; // what comes before it is an rc file's greeting
const KIND: Record<string, string> = { alias: 'an alias', function: 'a shell function', builtin: 'a builtin', reserved: 'a reserved word', keyword: 'a reserved word' };

export const validShortName = (n: string): boolean => /^[a-z0-9_][a-z0-9_-]*$/.test(n) && n !== 'switchboard';

/**
 * What `name` already is in the user's login shell: "an alias", "a shell function", "a builtin", "a reserved word",
 * a program's path, or null when it's free. zsh's `whence`, or bash's `type`; any other shell is checked with zsh.
 * Throws when the shell doesn't answer within 5 s, so a slow shell never counts as "free".
 */
export async function whatIs(name: string, shell: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const bash = path.basename(shell) === 'bash';
  const check = bash ? 'type -t -- "$1"; type -P -- "$1"' : 'whence -w -- "$1"; whence -p -- "$1"';
  const r = await loginShell(bash || path.basename(shell) === 'zsh' ? shell : '/bin/zsh', `printf '\\n%s\\n' ${MARK}; ${check}`, [name], env, SHELL_MS);
  if (!r) throw new Error(`Couldn't check \`${name}\` in your shell.`);
  const [kindLine = '', ...rest] = r.out.slice(r.out.lastIndexOf(MARK) + MARK.length).split('\n').map((l) => l.trim()).filter(Boolean);
  const kind = bash ? kindLine : kindLine.slice(`${name}: `.length);
  if (!kind || kind === 'none') return null;
  return KIND[kind] ?? rest.find((l) => l.startsWith('/')) ?? 'a program';
}

export interface InstallOptions {
  bundle: string;
  binDirs: string[];
  shell: string;
  settings: Settings['cli'];
  /** The login PATH; main has already put it in process.env (login-path.ts). */
  path?: string;
  env?: NodeJS.ProcessEnv;
  /** Tests pass a lookup table; by default the login shell answers. */
  whatIs?: (name: string) => Promise<string | null>;
}

/**
 * Links `switchboard`, and the short name if set, into the first bin folder on PATH the user can write, or repairs
 * a link of ours that points into another bundle. Only when the app runs from /Applications and the user hasn't
 * uninstalled it. A short name that is no longer set loses its link. The note says what happened or what's in the way.
 */
export async function ensureInstalled(o: InstallOptions): Promise<{ note?: string; installed: boolean }> {
  if (!o.bundle.startsWith('/Applications/') || o.settings.installed === false) return { installed: false };
  const target = path.join(o.bundle, 'Contents/Resources/bin/switchboard');
  const look = o.whatIs ?? ((n: string) => whatIs(n, o.shell, o.env ?? process.env));
  const onPath = new Set((o.path ?? process.env.PATH ?? '').split(':'));
  const dir = o.binDirs.find((d) => onPath.has(d) && writable(d));
  const short = o.settings.shortName || undefined;
  for (const p of ourLinks(o.binDirs)) if (!["switchboard", short].includes(path.basename(p))) fs.unlinkSync(p);

  const main = await place('switchboard', target, o.binDirs, dir, look);
  const notes = [main.note];
  if (short && !validShortName(short)) notes.push(`\`${short}\` can't be a short name. Use a-z, 0-9, _ and -, not starting with -, and not switchboard.`);
  else if (short) notes.push((await place(short, target, o.binDirs, dir, look)).note);
  const note = notes.filter(Boolean).join(' ');
  return { installed: main.ok, ...(note && { note }) };
}

async function place(name: string, target: string, binDirs: string[], dir: string | undefined, look: (n: string) => Promise<string | null>) {
  const mine = binDirs.map((d) => path.join(d, name)).filter((p) => OURS.test(linkTo(p) ?? ''));
  if (mine.length) {
    for (const p of mine) if (linkTo(p) !== target) relink(p, target); // into an old bundle: repaired
    const r = await look(name);
    const ok = !r || mine.some((p) => sameFile(p, r)) || real(r) === real(target);
    return { ok: true, note: ok ? undefined : `\`${name}\` now runs ${r}, not Switchboard` };
  }
  const r = await look(name);
  if (r && real(r) === real(target)) return { ok: true }; // linked by hand somewhere else (README)
  if (r) return { ok: false, note: `\`${name}\` is already ${r}` };
  if (!dir) return { ok: false, note: NO_DIR };
  const p = path.join(dir, name);
  if (fs.lstatSync(p, { throwIfNoEntry: false })) return { ok: false, note: `\`${name}\` is already ${p}` };
  fs.symlinkSync(target, p);
  return { ok: true, note: name === 'switchboard' ? INSTALLED : `\`${name}\` runs Switchboard now.` };
}

/** Removes every link of ours in `binDirs`, and nothing else; returns what it removed. */
export function uninstall(binDirs: string[]): string[] {
  const gone = ourLinks(binDirs);
  for (const p of gone) fs.unlinkSync(p);
  return gone;
}

function ourLinks(binDirs: string[]): string[] {
  return binDirs.flatMap((d) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return []; // a folder that isn't there has none
    }
    return entries.filter((e) => e.isSymbolicLink()).map((e) => path.join(d, e.name)).filter((p) => OURS.test(linkTo(p) ?? ''));
  });
}

function relink(p: string, target: string): void {
  fs.unlinkSync(p);
  fs.symlinkSync(target, p);
}

function linkTo(p: string): string | null {
  try {
    return fs.readlinkSync(p);
  } catch {
    return null;
  }
}

function writable(d: string): boolean {
  try {
    fs.accessSync(d, fs.constants.W_OK);
    return fs.statSync(d).isDirectory();
  } catch {
    return false;
  }
}

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** The same directory entry, even through a symlinked folder or when the link itself dangles. */
function sameFile(a: string, b: string): boolean {
  const x = fs.lstatSync(a, { throwIfNoEntry: false }), y = fs.lstatSync(b, { throwIfNoEntry: false });
  return !!x && !!y && x.dev === y.dev && x.ino === y.ino;
}
