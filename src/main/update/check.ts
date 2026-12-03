import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { CommandRunner } from '../../shared/types';

/** The bundle ID every update must carry (electron-builder.yml `appId`). */
export const BUNDLE_ID = 'com.switchboard.app';
const CHECK_MS = 30_000;
const DOWNLOAD_MS = 10 * 60_000;

export type Found = { kind: 'none' } | { kind: 'newer'; version: string; tag: string; url: string } | { kind: 'problem'; problem: string };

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

/** Where releases are read from: GitHub's REST API, unauthenticated (60 requests an hour; a check is every 6 hours). */
export const GITHUB_API = 'https://api.github.com';
/** How the updater reaches GitHub; tests point it at a local HTTPS server. */
export interface Http {
  api?: string;
  fetch?: typeof fetch;
}

const OFFLINE = "Can't reach GitHub. Updates are checked again later.";

/** A plain reason for a GitHub answer that isn't 2xx (spec 6.12). */
export function httpProblem(status: number, doing = "Couldn't check for updates"): string {
  if (status === 403 || status === 429) return "GitHub's limit on update checks was reached. Updates are checked again later.";
  return `${doing}: GitHub answered ${status}.`;
}

/** The latest release of `slug`, whether it's newer than `current`, and where its zip for `arch` is. */
export async function findRelease(slug: string, current: string, arch: Arch = 'arm64', http: Http = {}): Promise<Found> {
  let res: Response;
  try {
    res = await (http.fetch ?? fetch)(`${http.api ?? GITHUB_API}/repos/${slug}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Switchboard', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(CHECK_MS)
    });
  } catch {
    return { kind: 'problem', problem: OFFLINE };
  }
  if (res.status === 404) return { kind: 'none' }; // no release yet
  if (!res.ok) return { kind: 'problem', problem: httpProblem(res.status) };
  let rel: { tag_name?: unknown; assets?: { name?: unknown; browser_download_url?: unknown }[] };
  try {
    rel = (await res.json()) as typeof rel;
  } catch {
    return { kind: 'problem', problem: "Couldn't check for updates: GitHub's answer wasn't JSON." };
  }
  const tag = String(rel.tag_name);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version) return { kind: 'problem', problem: `Couldn't check for updates: the latest release's tag, ${tag}, isn't v<version>.` };
  if (!isNewer(version, current)) return { kind: 'none' };
  const zip = zipName(version, arch);
  const url = (rel.assets ?? []).find((a) => a.name === zip)?.browser_download_url;
  if (typeof url !== 'string' || !url.startsWith('https://')) return { kind: 'problem', problem: `Switchboard ${version} has no update file (${zip}).` };
  return { kind: 'newer', version, tag, url };
}

/** Null if the Info.plist (as JSON) is Switchboard at `version`, else the reason the update was discarded. */
export function verifyInfo(info: Record<string, unknown>, version: string): string | null {
  return info.CFBundleIdentifier === BUNDLE_ID && info.CFBundleShortVersionString === version
    ? null
    : `The downloaded update isn't Switchboard ${version}, so it was discarded.`;
}

/**
 * Downloads the release's zip (`url`, its browser_download_url) into `dir` (emptied first), unpacks it with ditto and
 * checks the bundle. A bundle that fails the check is deleted. `runner` runs ditto and plutil.
 */
export async function downloadUpdate(
  runner: CommandRunner,
  url: string,
  version: string,
  dir: string,
  arch: Arch = 'arm64',
  http: Http = {}
): Promise<{ app: string } | { problem: string }> {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const discard = (problem: string) => {
    fs.rmSync(dir, { recursive: true, force: true });
    return { problem };
  };
  const zip = path.join(dir, zipName(version, arch));
  try {
    const res = await (http.fetch ?? fetch)(url, { headers: { 'User-Agent': 'Switchboard' }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok || !res.body) return discard(httpProblem(res.status, `Couldn't download Switchboard ${version}`));
    await pipeline(Readable.fromWeb(res.body as ReadableStream), fs.createWriteStream(zip));
  } catch {
    return discard(`Couldn't download Switchboard ${version}: the download from GitHub didn't finish. Updates are checked again later.`);
  }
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
