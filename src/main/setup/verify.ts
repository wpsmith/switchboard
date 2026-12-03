// Checking and unpacking a download (setup spec 3.6), all through the runner: argv, no shell.
import fs from 'node:fs';
import type { CommandRunner } from '../../shared/types';
import type { Verify } from './sources';

const CODE_MS = 5 * 60_000; // a deep check of a large app on a busy Mac
const UNPACK_MS = 5 * 60_000;
const NOTARIZED = 'source=Notarized Developer ID';

const first = (s: string, or: string) => s.trim().split('\n')[0] || or;

/**
 * codesign with a Team ID requirement (`-R=` makes the rest requirement text, not a file), then, if notarized,
 * spctl. spctl's exec check assesses apps only; a bare command (gh) is assessed by its own signature instead.
 */
export async function verifyCode(runner: CommandRunner, name: string, p: string, v: Verify): Promise<void> {
  const fail = (out: string, code: number) => new Error(`${name}'s code signature didn't check out: ${first(out, `exit ${code}`)}`);
  const req = v.teamId ? [`-R=anchor apple generic and certificate leaf[subject.OU] = "${v.teamId}"`] : [];
  const cs = await runner.run(['codesign', '--verify', '--strict', ...(v.deep ? ['--deep'] : []), ...req, p], { timeoutMs: CODE_MS });
  if (cs.code !== 0) throw fail(cs.stderr, cs.code);
  if (!v.notarized) return;
  const kind = p.endsWith('.app') ? ['-t', 'exec'] : ['-t', 'open', '--context', 'context:primary-signature'];
  const sp = await runner.run(['spctl', '-a', ...kind, '-vv', p], { timeoutMs: CODE_MS });
  if (sp.code !== 0 || !sp.stderr.includes(NOTARIZED)) throw fail(sp.stderr, sp.code);
}

/** Every name relative and inside the folder: no leading /, no `..` part. */
export const safeNames = (names: string[]): boolean => names.length > 0 && names.every((n) => !n.startsWith('/') && !n.split('/').includes('..'));

/** Lists the tar.gz, refuses unsafe names, then extracts into `dir` (made here); the names, without `./` or a trailing /. */
export async function extractTar(runner: CommandRunner, tgz: string, dir: string): Promise<string[]> {
  const list = await runner.run(['tar', '-tzf', tgz], { timeoutMs: UNPACK_MS });
  if (list.code !== 0) throw new Error(`Couldn't read the download: ${first(list.stderr, `tar exited with ${list.code}`)}`);
  const names = list.stdout.split('\n').filter(Boolean);
  if (!safeNames(names)) throw new Error('The download holds files outside its folder. Nothing was installed.');
  fs.mkdirSync(dir);
  const x = await runner.run(['tar', '-xzf', tgz, '-C', dir], { timeoutMs: UNPACK_MS });
  if (x.code !== 0) throw new Error(`Couldn't unpack the download: ${first(x.stderr, `tar exited with ${x.code}`)}`);
  return names.map((n) => n.replace(/^(\.\/)+/, '').replace(/\/$/, '')).filter((n) => n && n !== '.');
}

/** ditto keeps an app's signature intact, and puts `..` names inside `dir` rather than above it. */
export async function extractZip(runner: CommandRunner, zip: string, dir: string): Promise<void> {
  const x = await runner.run(['ditto', '-x', '-k', zip, dir], { timeoutMs: UNPACK_MS });
  if (x.code !== 0) throw new Error(`Couldn't unpack the download: ${first(x.stderr, `ditto exited with ${x.code}`)}`);
}

/**
 * A pkg (aws spec 4.1): pkgutil finds it notarized and its leaf certificate a Developer ID Installer of `team`, then
 * spctl's install check accepts it as notarized, of the same team. Output from either stream counts.
 */
export async function verifyPkg(runner: CommandRunner, name: string, pkg: string, team: string): Promise<void> {
  const fail = (out: string, code: number) => new Error(`${name}'s signature didn't check out: ${first(out, `exit ${code}`)}`);
  const ps = await runner.run(['pkgutil', '--check-signature', pkg], { timeoutMs: CODE_MS });
  const out = `${ps.stdout}\n${ps.stderr}`, leaf = /^\s*1\. Developer ID Installer: .* \(([A-Z0-9]+)\)\s*$/m.exec(out)?.[1];
  if (ps.code !== 0 || !out.includes('Notarization: trusted by the Apple notary service') || leaf !== team) throw fail(ps.code === 0 ? `not notarized by Apple, or not signed by Team ID ${team}` : out, ps.code);
  const sp = await runner.run(['spctl', '-a', '-vv', '-t', 'install', pkg], { timeoutMs: CODE_MS });
  const said = `${sp.stderr}\n${sp.stdout}`;
  if (sp.code !== 0 || !said.includes(NOTARIZED) || !said.includes(`(${team})`)) throw fail(said, sp.code);
}
