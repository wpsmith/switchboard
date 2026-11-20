import os from 'node:os';
import path from 'node:path';
import type { CommandRunner } from '../../shared/types';

const LIST_MS = 10_000;

/**
 * Subfolder names of `dir` on the runner's machine, sorted case-insensitively, without dot-folders,
 * for the New session form's folder browser (spec 6.10). Locally there's no shell, so `~` is expanded here.
 */
export async function listFolders(runner: CommandRunner, dir: string): Promise<string[]> {
  const where = runner.machine === 'local' ? dir.replace(/^~(?=\/|$)/, os.homedir()) : dir;
  const r = await runner.run(['find', where, '-mindepth', '1', '-maxdepth', '1', '-type', 'd'], { timeoutMs: LIST_MS });
  if (r.code !== 0) throw new Error(`Can't list ${dir}: ${r.stderr.trim()}`);
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((p) => path.posix.basename(p))
    .filter((n) => !n.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}
