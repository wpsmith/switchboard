// Setup's local checks (setup spec 3.2): where a tool is on PATH, its version, and whether gh is signed in.
// A check never installs, starts or changes anything.
import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, SetupRow } from '../../shared/types';

export type Tool = 'claude' | 'tmux' | 'herdr' | 'gh' | 'aws';

const VERSION_ARG: Record<Tool, string> = { claude: '--version', tmux: '-V', herdr: '--version', gh: '--version', aws: '--version' };
const VERSION: Record<Tool, RegExp> = { claude: /^(\d+\.\d+\.\d+)/, tmux: /^tmux (\S+)/, herdr: /^herdr (\S+)/, gh: /^gh version (\S+)/, aws: /^aws-cli\/(\S+)/ };
const CHECK_MS = 5_000;
const HERDR_MIN = '0.9.1'; // what tests/fixtures/herdr-agent-get.json came from: `herdr agent` and `herdr pane`

export const HERDR_TOO_OLD = `Switchboard needs herdr ${HERDR_MIN} or newer.`;
export const CLAUDE_MISSING: Pick<SetupRow, 'state' | 'action' | 'note' | 'details'> = {
  state: 'missing',
  action: 'recheck',
  note: 'Not found on this Mac. Install it from Anthropic, then Re-check.',
  details: [['Install page', 'https://code.claude.com/docs/en/setup']]
};

export const parseVersion = (tool: Tool, stdout: string): string | null => VERSION[tool].exec(stdout.trimStart())?.[1] ?? null;

/** `3.5a` -> [[3, 5], 'a']; null for anything with another suffix (`next-3.6`, `3.6-rc1`). */
function parts(v: string): [number[], string] | null {
  const m = /^(\d+(?:\.\d+)*)([a-z]?)$/.exec(v);
  return m ? [m[1].split('.').map(Number), m[2]] : null;
}

/** True when `b` is newer than `a`: dotted numbers, then a trailing letter after the bare number (3.5 < 3.5a < 3.6). */
export function newer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false; // can't tell: never offer an update on a guess
  for (let i = 0; i < Math.max(x[0].length, y[0].length); i++) {
    const d = (y[0][i] ?? 0) - (x[0][i] ?? 0);
    if (d) return d > 0;
  }
  return y[1] > x[1];
}

export const tooOld = (tool: string, version: string): boolean => tool === 'herdr' && newer(version, HERDR_MIN);

/** The first executable file named `tool` on `pathEnv`. Main's PATH is already the login shell's (login-path.ts). */
export function which(tool: string, pathEnv = process.env.PATH ?? ''): string | null {
  for (const d of pathEnv.split(':')) {
    if (!d) continue;
    const p = path.join(d, tool);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
      // not here
    }
  }
  return null;
}

/** Where `tool` is and its version (null when its output can't be read), or null when it isn't on PATH. */
export async function detect(runner: CommandRunner, tool: Tool, pathEnv?: string): Promise<{ path: string; version: string | null } | null> {
  const p = which(tool, pathEnv);
  if (!p) return null;
  // The copy found, by path: what the row shows is what ran.
  const r = await runner.run([p, VERSION_ARG[tool]], { timeoutMs: CHECK_MS });
  return { path: p, version: r.code === 0 ? parseVersion(tool, r.stdout) : null };
}

/**
 * gh signed in to github.com, then able to see `slug` (the updater's repo; null in a dev run, which checks only the
 * sign-in). Signed out: missing, Sign in. No access: waiting on the repo's owner.
 */
export async function ghAuth(runner: CommandRunner, slug: string | null, gh = 'gh'): Promise<Pick<SetupRow, 'state' | 'action' | 'note'>> {
  const status = await runner.run([gh, 'auth', 'status', '--hostname', 'github.com'], { timeoutMs: CHECK_MS });
  if (status.code !== 0) return { state: 'missing', action: 'login' };
  if (!slug) return { state: 'done' };
  const api = await runner.run([gh, 'api', `repos/${slug}`, '--silent'], { timeoutMs: CHECK_MS });
  return api.code === 0 ? { state: 'done' } : { state: 'you', note: "Signed in, but this account can't see the Switchboard repo. Ask the owner to add you." };
}
