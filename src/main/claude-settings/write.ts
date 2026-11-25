// Every write to a settings file goes through writeSettingsFile (spec 5.5): check, resolve symlinks, refuse a
// file that changed on disk, back up into the data folder (0700/0600), write atomically, read back, prune.
// Any refusal before the rename leaves the original byte for byte and no temp file.
import { createHash, randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { checkText } from './check';
import type { BackupInfo, SettingsFileRef, WriteRefusal, WriteResult } from '../../shared/claude-settings';

export const KEEP_BACKUPS = 50;
export const KEEP_DAYS = 30;
const DAY_MS = 86_400_000;

/** The fs functions writeSettingsFile uses; tests replace single ones to inject faults. */
export type WriteIo = Pick<typeof fsp, 'readFile' | 'writeFile' | 'open' | 'rename' | 'rm' | 'mkdir' | 'chmod' | 'stat' | 'lstat' | 'realpath'>;

export const hashText = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
export const stableId = (realPath: string): string => createHash('sha256').update(realPath, 'utf8').digest('hex').slice(0, 16);
export const backupName = (name: string, at: Date): string => `${name}.${at.toISOString().replace(/:/g, '-')}.bak`;

const bakPattern = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d\\.\\d{3}Z\\.bak$`);
/** The time in a backupName, back as ms. */
const timeOf = (file: string, name: string) => Date.parse(file.slice(name.length + 1, -4).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'));
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The real file: symlinks resolved, or for a missing file its resolved folder plus the name, or the path as given
 * when the folder is missing too. null for a dangling symlink, which a rename would replace with a regular file.
 */
async function realTarget(p: string, io: Pick<WriteIo, 'realpath' | 'lstat'>): Promise<string | null> {
  try {
    return await io.realpath(p);
  } catch (e) {
    if (code(e) !== 'ENOENT') throw e;
  }
  if (await io.lstat(p).then(() => true, () => false)) return null;
  try {
    return path.join(await io.realpath(path.dirname(p)), path.basename(p));
  } catch (e) {
    if (code(e) !== 'ENOENT') throw e;
    return p;
  }
}

/** Writes `bytes` to a new 0600 backup and reads it back; any failure removes what it wrote and throws. */
async function writeBackup(io: WriteIo, folder: string, real: string, bytes: Buffer, at: Date): Promise<string> {
  await io.mkdir(folder, { recursive: true, mode: 0o700 });
  await io.chmod(folder, 0o700);
  await io.writeFile(path.join(folder, 'path.txt'), real, { flag: 'wx', mode: 0o600 }).catch((e) => {
    if (code(e) !== 'EEXIST') throw e;
  });
  const bak = path.join(folder, backupName(path.basename(real), at));
  try {
    await io.writeFile(bak, bytes, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (code(e) !== 'EEXIST') await io.rm(bak, { force: true }).catch(() => {}); // EEXIST: not ours to remove
    throw e;
  }
  try {
    await io.chmod(bak, 0o600);
    if (!(await io.readFile(bak)).equals(bytes)) throw new Error('the backup read back different');
  } catch (e) {
    await io.rm(bak, { force: true }).catch(() => {});
    throw e;
  }
  return bak;
}

export async function writeSettingsFile(
  ref: Pick<SettingsFileRef, 'path' | 'kind' | 'readOnly' | 'format'>,
  text: string,
  baseHash: string | null,
  o: { saveAnyway: boolean; backupsDir: string; rulePattern: RegExp | null; now?: () => Date; io?: Partial<WriteIo> }
): Promise<WriteResult> {
  const io: WriteIo = { ...fsp, ...o.io };
  const at = (o.now ?? (() => new Date()))();
  const name = path.basename(ref.path);
  const no = (reason: WriteRefusal, message: string, extra: { rules?: string[]; line?: number } = {}): WriteResult => ({ ok: false, reason, message, ...extra });

  // 1-2. Read only, then the text.
  if (ref.readOnly) return no('read-only', `${name} is read only.`);
  const c = checkText(text, ref, o.rulePattern);
  if (c.syntax) return no('syntax', `Line ${c.syntax.line}, col ${c.syntax.column}: ${c.syntax.message}`, { line: c.syntax.line });
  if (c.shape) return no('shape', c.shape);
  if (c.badRules.length && !o.saveAnyway) return no('rule', `${c.badRules.length === 1 ? 'A rule doesn’t' : `${c.badRules.length} rules don’t`} match the schema's rule pattern.`, { rules: c.badRules });

  // 3-4. The real file, and the conflict check against what the buffer loaded.
  let real: string | null;
  let current: Buffer | null;
  try {
    real = await realTarget(ref.path, io);
    if (real === null) return no('write', `${name} is a symlink to a file that doesn't exist.`);
    current = await io.readFile(real).catch((e) => {
      if (code(e) === 'ENOENT') return null;
      throw e;
    });
  } catch (e) {
    return no('write', `Couldn't read ${name}: ${msg(e)}`);
  }
  if ((current && hashText(current.toString('utf8'))) !== baseHash) return no('conflict', `${name} changed on disk`);

  // 5. The backup, before anything else is written. The bytes backed up are the ones just hashed.
  let backup: string | null = null;
  if (current) {
    try {
      backup = await writeBackup(io, path.join(o.backupsDir, ref.kind, stableId(real)), real, current, at);
    } catch (e) {
      return no('backup', `Couldn't back up ${name}, so nothing was written: ${msg(e)}`);
    }
  }

  // 6. Temp file in the same folder, with the original's mode (never looser), synced, renamed over the real path.
  const dir = path.dirname(real);
  let mode = ref.kind === 'claude-project' || ref.kind === 'project-mcp' ? 0o644 : 0o600;
  let createdDir = false;
  let tmp: string | null = null;
  try {
    if (current) mode = (await io.stat(real)).mode & 0o777;
    else
      // ~/.claude holds the user's settings and transcripts: private, as Claude Code makes it. A project's .claude/ is shared.
      await io.mkdir(dir, ref.kind === 'claude-user' ? { mode: 0o700 } : undefined).then(
        () => (createdDir = true),
        (e) => {
          if (code(e) !== 'EEXIST') throw e; // ENOENT: the project folder itself is gone, and isn't recreated
        }
      );
    const t = path.join(dir, `.${path.basename(real)}.switchboard-${process.pid}-${randomBytes(3).toString('hex')}.tmp`);
    const fh = await io.open(t, 'wx', mode);
    tmp = t;
    try {
      await fh.chmod(mode); // open's mode is masked by the umask
      await io.writeFile(fh, text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    // Claude Code writes settings.local.json itself, so look again just before the rename: a change since step 4
    // would otherwise be lost, and it isn't in the backup. ponytail: a window of one read remains; Claude Code
    // honours no lock, so closing it fully isn't possible from here.
    const again = await io.readFile(real).catch((e) => (code(e) === 'ENOENT' ? null : Promise.reject(e)));
    if (again === null ? current !== null : !current?.equals(again)) {
      await io.rm(t, { force: true }).catch(() => {});
      tmp = null;
      return no('conflict', `${name} changed on disk`);
    }
    await io.rename(t, real);
    tmp = null;
  } catch (e) {
    if (tmp) await io.rm(tmp, { force: true }).catch(() => {});
    return no('write', `Couldn't write ${name}; it is unchanged: ${msg(e)}`);
  }
  // ponytail: best effort, since the rename has already happened; a failing folder fsync is not a failed save.
  await io.open(dir, 'r').then(async (d) => {
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  }).catch(() => {});

  // 7. Read back. Same hash means the same text, so it parses as it did in step 2.
  const hash = hashText(text);
  const back = await io.readFile(real).then((b) => hashText(b.toString('utf8')), () => null);
  if (back !== hash) return no('write', `${name} was written but reads back different.${backup ? ` The version before is at ${backup}` : ''}`);

  // 8. Prune. A failure here never undoes a good save.
  if (backup) await pruneBackups(path.dirname(backup), path.basename(real), path.basename(backup), at).catch(() => {});
  return { ok: true, hash, backup, created: !current, createdDir, mode, at: at.getTime() };
}

/** Keeps the newest KEEP_BACKUPS `<name>.<time>.bak` in `folder` plus every one from the last KEEP_DAYS, and `keep`. */
export async function pruneBackups(folder: string, name: string, keep: string, now: Date): Promise<string[]> {
  const re = bakPattern(name);
  const cutoff = now.getTime() - KEEP_DAYS * DAY_MS;
  // The ISO times are fixed width, so names sort by time.
  const names = (await fsp.readdir(folder)).filter((n) => re.test(n)).sort().reverse();
  const doomed = names.filter((n, i) => i >= KEEP_BACKUPS && timeOf(n, name) < cutoff && n !== path.basename(keep));
  for (const n of doomed) await fsp.rm(path.join(folder, n));
  return doomed;
}

/** The data folder's backup folder for the file, symlinks resolved. */
export async function backupsFolder(ref: Pick<SettingsFileRef, 'path' | 'kind'>, backupsDir: string): Promise<string> {
  const real = (await realTarget(ref.path, fsp).catch(() => null)) ?? ref.path;
  return path.join(backupsDir, ref.kind, stableId(real));
}

/** The file's backups, newest first: the data folder's, plus for claude-user the older ones beside the file. */
export async function listBackups(ref: Pick<SettingsFileRef, 'path' | 'kind'>, backupsDir: string): Promise<BackupInfo[]> {
  const real = (await realTarget(ref.path, fsp).catch(() => null)) ?? ref.path;
  const name = path.basename(real);
  const folder = path.join(backupsDir, ref.kind, stableId(real));
  const out: BackupInfo[] = [];
  const re = bakPattern(name);
  for (const n of await fsp.readdir(folder).catch(() => [])) {
    if (!re.test(n)) continue;
    const file = path.join(folder, n);
    out.push({ file, at: timeOf(n, name), size: (await fsp.stat(file)).size, older: false });
  }
  if (ref.kind === 'claude-user') {
    // Where the hook setup wrote them before this function existed: beside the path it was given.
    const dir = path.dirname(ref.path);
    const prefix = `${path.basename(ref.path)}.switchboard-backup-`;
    for (const n of await fsp.readdir(dir).catch(() => [])) {
      if (!n.startsWith(prefix)) continue;
      const file = path.join(dir, n);
      const st = await fsp.lstat(file); // never a symlink: readBackup reads only what this lists
      if (st.isFile()) out.push({ file, at: st.mtime.getTime(), size: st.size, older: true });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** A backup's text; only a file listBackups returns for this ref. */
export async function readBackup(ref: Pick<SettingsFileRef, 'path' | 'kind'>, backupsDir: string, file: string): Promise<string> {
  if (!(await listBackups(ref, backupsDir)).some((b) => b.file === file)) throw new Error(`Not a backup of ${path.basename(ref.path)}`);
  return fsp.readFile(file, 'utf8');
}
