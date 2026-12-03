// What Setup installed (setup spec 3.3), in <dataDir>/setup/managed.json. Only a managed copy is ever replaced:
// the recorded path, still a regular file (an app: a folder) with the recorded SHA-256.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

export interface Managed {
  path: string;
  version: string;
  sha256: string;
  at: number;
}

const file = (dataDir: string) => path.join(dataDir, 'setup/managed.json');

export function readManaged(dataDir: string): Record<string, Managed> {
  try {
    const v = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {}; // none yet, or unreadable: nothing counts as managed
  }
}

/** Written beside and renamed into place, so a reader never sees half a file. */
export function recordManaged(dataDir: string, tool: string, entry: Managed): void {
  const f = file(dataDir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...readManaged(dataDir), [tool]: entry }, null, 2));
    fs.renameSync(tmp, f);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** SHA-256 of a file, streamed; an .app by its Contents/Info.plist. */
// ponytail: an app is known by its Info.plist, not every file in it; Setup never replaces Ollama.app anyway (spec 3.7).
export async function hashOf(p: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(p.endsWith('.app') ? path.join(p, 'Contents/Info.plist') : p), h);
  return h.digest('hex');
}

export async function isManaged(dataDir: string, tool: string, p: string): Promise<boolean> {
  const m = readManaged(dataDir)[tool];
  if (!m || m.path !== p) return false;
  const st = fs.lstatSync(p, { throwIfNoEntry: false });
  if (!(p.endsWith('.app') ? st?.isDirectory() : st?.isFile())) return false; // a link now, or gone
  return (await hashOf(p).catch(() => null)) === m.sha256;
}

const BREW: Record<string, string> = { gh: 'gh', tmux: 'tmux', herdr: 'herdr', ollama: 'ollama', aws: 'awscli' }; // their Homebrew formulas

/** How to update a copy Setup didn't install, for the row's note. */
export function howTo(tool: string, p: string): string {
  if (p.startsWith('/opt/homebrew/') && BREW[tool]) return `Run \`brew upgrade ${BREW[tool]}\`.`;
  if (tool === 'herdr') return 'Run `herdr update`.';
  return 'Update it the way you installed it.';
}
