import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, RunResult } from '../../shared/types';

/** The bundle ID every update must carry (electron-builder.yml `appId`). */
export const BUNDLE_ID = 'com.switchboard.app';
const CHECK_MS = 30_000;
const DOWNLOAD_MS = 10 * 60_000;

export type Found = { kind: 'none' } | { kind: 'newer'; version: string; tag: string } | { kind: 'problem'; problem: string };

const parts = (v: string): number[] => v.split('.').map(Number);

/** True if version `a` (x.y.z) is newer than `b`. */
export function isNewer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** `owner/repo` from package.json's `repository` (a string or `{ url }`), or null if it isn't a GitHub repo. */
export function repoSlug(repository: unknown): string | null {
  const url = typeof repository === 'string' ? repository : (repository as { url?: unknown } | undefined)?.url;
  if (typeof url !== 'string') return null;
  const m = /^(?:git\+)?(?:https:\/\/github\.com\/|git@github\.com:|github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url.trim());
  return m ? m[1] : null;
}

export type Arch = 'arm64' | 'x64';

/**
 * The build a copy updates to: its running arch, except the Intel build under Rosetta, which moves to the native one.
 * A universal copy runs as its Mac's arch, so it updates to that thin build.
 */
export const updateArch = (arch: string, translated = false): Arch => (arch === 'x64' && !translated ? 'x64' : 'arm64');

/** The release's update file. The arm64 name is the one every copy from 0.1 on downloads: never change it. */
export const zipName = (version: string, arch: Arch = 'arm64'): string => `Switchboard-${version}-${arch}.zip`;

/** A plain reason for a failed gh call (spec 6.12: missing, signed out, no access, offline). */
export function ghProblem(r: RunResult, slug: string, doing = "Couldn't check for updates"): string {
  const err = r.stderr;
  if (r.code === 127) return "Updates need the GitHub CLI (gh), and it isn't installed.";
  if (/gh auth login|not logged in/i.test(err)) return 'Updates need gh to be signed in. Run gh auth login in Terminal.';
  if (/HTTP 40[34]|Could not resolve to a Repository/i.test(err)) return `This GitHub account can't see ${slug}. Updates need access to it.`;
  if (r.code === 124 || /error connecting|could not resolve host|network is unreachable|i\/o timeout|dial tcp/i.test(err)) return "Can't reach GitHub. Updates are checked again later.";
  return `${doing}: ${err.trim().split('\n')[0] || `gh exited with ${r.code}`}`;
}

/** The latest release of `slug`, and whether it's newer than `current`. */
export async function findRelease(runner: CommandRunner, slug: string, current: string, arch: Arch = 'arm64'): Promise<Found> {
  const r = await runner.run(['gh', 'release', 'view', '--repo', slug, '--json', 'tagName,assets'], { timeoutMs: CHECK_MS });
  if (r.code !== 0) return /release not found/i.test(r.stderr) ? { kind: 'none' } : { kind: 'problem', problem: ghProblem(r, slug) };
  let rel: { tagName?: unknown; assets?: { name?: unknown }[] };
  try {
    rel = JSON.parse(r.stdout);
  } catch {
    return { kind: 'problem', problem: "Couldn't check for updates: gh's answer wasn't JSON." };
  }
  const tag = String(rel.tagName);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version) return { kind: 'problem', problem: `Couldn't check for updates: the latest release's tag, ${tag}, isn't v<version>.` };
  if (!isNewer(version, current)) return { kind: 'none' };
  const zip = zipName(version, arch);
  if (!(rel.assets ?? []).some((a) => a.name === zip)) return { kind: 'problem', problem: `Switchboard ${version} has no update file (${zip}).` };
  return { kind: 'newer', version, tag };
}

/** Null if the Info.plist (as JSON) is Switchboard at `version`, else the reason the update was discarded. */
export function verifyInfo(info: Record<string, unknown>, version: string): string | null {
  return info.CFBundleIdentifier === BUNDLE_ID && info.CFBundleShortVersionString === version
    ? null
    : `The downloaded update isn't Switchboard ${version}, so it was discarded.`;
}

/**
 * Downloads the release's zip into `dir` (emptied first), unpacks it with ditto and checks the bundle.
 * A bundle that fails the check is deleted.
 */
export async function downloadUpdate(
  runner: CommandRunner,
  slug: string,
  tag: string,
  version: string,
  dir: string,
  arch: Arch = 'arm64'
): Promise<{ app: string } | { problem: string }> {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const discard = (problem: string) => {
    fs.rmSync(dir, { recursive: true, force: true });
    return { problem };
  };
  const got = await runner.run(['gh', 'release', 'download', tag, '--repo', slug, '--pattern', `Switchboard-*-${arch}.zip`, '--dir', dir], { timeoutMs: DOWNLOAD_MS });
  if (got.code !== 0) return discard(ghProblem(got, slug, `Couldn't download Switchboard ${version}`));
  const zip = path.join(dir, zipName(version, arch));
  if (!fs.existsSync(zip)) return discard(`Couldn't download Switchboard ${version}: ${zipName(version, arch)} wasn't there.`);
  const unzip = await runner.run(['ditto', '-x', '-k', zip, dir], { timeoutMs: DOWNLOAD_MS });
  fs.rmSync(zip, { force: true });
  if (unzip.code !== 0) return discard(`Couldn't unpack Switchboard ${version}: ${unzip.stderr.trim().split('\n')[0]}`);
  const app = path.join(dir, 'Switchboard.app');
  const plist = await runner.run(['plutil', '-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')], { timeoutMs: CHECK_MS });
  let info: Record<string, unknown> = {};
  try {
    info = plist.code === 0 ? JSON.parse(plist.stdout) : {};
  } catch {
    // unreadable: fails the check below
  }
  const bad = verifyInfo(info, version);
  return bad ? discard(bad) : { app };
}
