// Where each tool comes from (setup spec 3.5): its latest version, download URL, size and SHA-256, each from the
// publisher, cross-checked where two of them say. Resolvers throw a message for the row; nothing is downloaded here.
import crypto from 'node:crypto';
import { ALLOW, follow } from './fetch';
import { PINS, type Pin } from './pins';

export interface Verify {
  /** The Developer ID Team ID the code signature must carry. */
  teamId?: string;
  /** Apple notarized it (spctl). */
  notarized?: boolean;
  /** Check every nested piece of code (an app). */
  deep?: boolean;
  /** A pkg: the Developer ID Installer Team ID its signature must carry, notarized too (verifyPkg). */
  pkgTeamId?: string;
}

export interface Source {
  version: string;
  url: string;
  sha256: string;
  size: number;
  verify: Verify;
}

export const BASE = {
  herdr: 'https://herdr.dev', github: 'https://api.github.com', claude: 'https://downloads.claude.ai', registry: 'https://registry.ollama.ai',
  awsChangelog: 'https://raw.githubusercontent.com', aws: 'https://awscli.amazonaws.com'
};
export const AWS_TEAM = '94KV3E626L'; // AMZN Mobile LLC, who sign the AWS CLI's pkg

export interface SourceOptions {
  fetch?: typeof fetch;
  /** Tests point these at a fixture server, and pass its origin in `allow`. */
  base?: Partial<typeof BASE>;
  allow?: string[];
  /** Whose build to fetch: process.arch by default (x64 is Intel; anything else, Apple silicon). */
  arch?: string;
}

const intel = (o: SourceOptions) => (o.arch ?? process.arch) === 'x64';

const GET_MS = 15_000;
const VERSION = /^\d+\.\d+\.\d+$/; // before it goes in a URL
const HEX = /^[0-9a-f]{64}$/;

async function get(url: string, o: SourceOptions, headers?: Record<string, string>): Promise<Response> {
  const res = await follow(url, { fetch: o.fetch, allow: o.allow ?? [...ALLOW, ...Object.values(BASE)], headers, signal: AbortSignal.timeout(GET_MS) });
  if (!res.ok) throw new Error(`${new URL(url).origin} answered ${res.status}.`);
  return res;
}
const getJson = async (url: string, o: SourceOptions): Promise<any> => (await get(url, o)).json();
const base = (o: SourceOptions) => ({ ...BASE, ...o.base });

interface Asset { name: string; url: string; size: number; digest?: string }

/** A release's asset by name, with a usable size. */
function asset(release: any, name: string): Asset | null {
  const a = Array.isArray(release?.assets) ? release.assets.find((x: { name?: unknown }) => x?.name === name) : undefined;
  if (!a || typeof a.browser_download_url !== 'string' || !Number.isSafeInteger(a.size) || a.size <= 0) return null;
  return { name, url: a.browser_download_url, size: a.size, ...(typeof a.digest === 'string' && { digest: a.digest }) };
}

export function tmuxSource(pin: Pin = PINS.tmux): Source {
  return { version: pin.version, url: pin.url, sha256: pin.sha256, size: pin.size, verify: {} };
}

/** herdr.dev's latest.json (what herdr's own installer reads), agreed by the GitHub release it points to. */
export async function herdrSource(o: SourceOptions = {}): Promise<Source> {
  const m = await getJson(`${base(o).herdr}/latest.json`, o);
  const version = m?.version;
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error("herdr.dev's latest.json names no herdr version.");
  const key = intel(o) ? 'macos-x86_64' : 'macos-aarch64';
  const url = m.assets?.[key], sha256 = m.sha256?.[key];
  const a = asset(await getJson(`${base(o).github}/repos/herdrdev/herdr/releases/tags/v${version}`, o), `herdr-${key}`);
  if (!a || typeof sha256 !== 'string' || !HEX.test(sha256) || a.digest !== `sha256:${sha256}` || a.url !== url)
    throw new Error(`herdr.dev and GitHub disagree about herdr ${version}. Nothing was downloaded.`);
  return { version, url, sha256, size: a.size, verify: {} };
}

/**
 * A GitHub release's latest `zip`, its SHA-256 from the release's checksums file (lines of `<hex>  <listed name>`),
 * which the API's own digest, when it has one, must agree with.
 */
async function checksummed(o: SourceOptions, repo: string, tool: string, files: (v: string) => { zip: string; sums: string; listed: string }, verify: Verify): Promise<Source> {
  const release = await getJson(`${base(o).github}/repos/${repo}/releases/latest`, o);
  const tag = String(release?.tag_name);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
  if (!version) throw new Error(`The latest ${tool} release, ${tag}, isn't v<version>.`);
  const f = files(version);
  const zip = asset(release, f.zip), sums = asset(release, f.sums);
  if (!zip || !sums) throw new Error(`${tool} ${version} has no ${zip ? f.sums : f.zip}.`);
  const text = await (await get(sums.url, o)).text();
  const sha256 = text.split('\n').map((l) => /^([0-9a-f]{64}) +(\S+)$/.exec(l.trim())).find((m) => m?.[2] === f.listed)?.[1];
  if (!sha256 || (zip.digest && zip.digest !== `sha256:${sha256}`)) throw new Error(`${f.sums} and GitHub disagree about ${tool} ${version}. Nothing was downloaded.`);
  return { version, url: zip.url, sha256, size: zip.size, verify };
}

export const ghSource = (o: SourceOptions = {}): Promise<Source> => {
  const zip = (v: string) => `gh_${v}_macOS_${intel(o) ? 'amd64' : 'arm64'}.zip`;
  return checksummed(o, 'cli/cli', 'gh', (v) => ({ zip: zip(v), sums: `gh_${v}_checksums.txt`, listed: zip(v) }), { teamId: 'VEKTX9H2N7', notarized: true });
};

export const ollamaSource = (o: SourceOptions = {}): Promise<Source> =>
  checksummed(o, 'ollama/ollama', 'Ollama', () => ({ zip: 'Ollama-darwin.zip', sums: 'sha256sum.txt', listed: './Ollama-darwin.zip' }), { teamId: '3MU9H2V9Y9', notarized: true, deep: true });

/**
 * The AWS CLI's latest pkg (aws spec 4.1): the version heading CHANGELOG.rst starts with, and the versioned pkg's size.
 * AWS publishes no checksum for it, so `sha256` is empty and the pkg's signature is the check.
 */
export async function awsSource(o: SourceOptions = {}): Promise<Source> {
  const head = await (await get(`${base(o).awsChangelog}/aws/aws-cli/v2/CHANGELOG.rst`, o, { range: 'bytes=0-2047' })).text();
  const version = head.split('\n').map((l) => l.trim()).find((l) => VERSION.test(l));
  if (!version) throw new Error("The AWS CLI's CHANGELOG names no version.");
  const url = `${base(o).aws}/AWSCLIV2-${version}.pkg`;
  const res = await get(url, o, { range: 'bytes=0-0' });
  await res.body?.cancel();
  const size = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`awscli.amazonaws.com gave no size for AWS CLI ${version}.`);
  return { version, url, size, sha256: '', verify: { pkgTeamId: AWS_TEAM } };
}

/** The latest Claude Code version; it updates itself, so this is only compared, never downloaded. */
export async function claudeLatest(o: SourceOptions = {}): Promise<string> {
  const v = /^(\d+\.\d+\.\d+)/.exec((await (await get(`${base(o).claude}/claude-code-releases/latest`, o)).text()).trim())?.[1];
  if (!v) throw new Error("downloads.claude.ai didn't name a Claude Code version.");
  return v;
}

/**
 * A library model's (`name[:tag]`) latest digest: the SHA-256 of its registry manifest, as /api/tags gives it for a
 * pulled one. Null for any other model (hf.co/…, a namespace): those aren't looked up.
 */
export async function modelLatest(model: string, o: SourceOptions = {}): Promise<string | null> {
  const m = /^([a-z0-9][\w.-]*)(?::([\w.-]+))?$/i.exec(model);
  if (!m) return null;
  const res = await get(`${base(o).registry}/v2/library/${m[1]}/manifests/${m[2] ?? 'latest'}`, o, { accept: 'application/vnd.docker.distribution.manifest.v2+json' });
  return crypto.createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
}
