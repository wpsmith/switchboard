// Installing a tool (setup spec 3.7), each in its own scratch folder: download, check, then move into place. Never
// over a file Setup didn't put there, never with sudo, never through a shell.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandRunner, SetupRow } from '../../shared/types';
import { writable } from '../cli/install';
import { parseVersion, type Tool } from './detect';
import { download, scratch, SHA_MISMATCH, type DownloadOptions } from './fetch';
import { hashOf, isManaged, recordManaged } from './managed';
import type { Source } from './sources';
import { extractTar, extractZip, verifyCode } from './verify';

export interface InstallContext {
  runner: CommandRunner;
  /** managed.json's folder. */
  dataDir: string;
  /** Scratch folders go under <cacheDir>/setup/. */
  cacheDir: string;
  /** folder.ts's toolDir: null until the Command folder row is done. */
  toolDir: string | null;
  /** Where Ollama.app may go, in order; by default /Applications, then ~/Applications. */
  appDirs?: string[];
  /** Download origins; tests add their fixture server. */
  allow?: string[];
  fetch?: typeof fetch;
}

export type OnProgress = (p: NonNullable<SetupRow['progress']>) => void;
export interface Installed { path: string; version: string; sha256: string }

/** Gets a file to `dest`; the installer checks its size and SHA-256 again, whatever fetched it. */
export type FetchAsset = (pin: Pick<Source, 'url' | 'sha256' | 'size'>, dest: string, o: DownloadOptions) => Promise<void>;
export const httpsAsset: FetchAsset = (pin, dest, o) => download(pin.url, dest, o);

const NEEDS_FOLDER = 'Needs the command folder first';
const RUN_MS = 15_000;
const VERSION_ARG: Partial<Record<Tool, string>> = { tmux: '-V', herdr: '--version', gh: '--version' };

/** The pinned tmux: one file, `tmux`, in a tar.gz. `fetchAsset` may be swapped (`gh release download`); the pin still decides. */
export async function installTmux(ctx: InstallContext, source: Source, signal: AbortSignal, onProgress: OnProgress, fetchAsset: FetchAsset = httpsAsset): Promise<Installed> {
  const dest = await target(ctx, 'tmux');
  return inScratch(ctx, async (dir) => {
    const tgz = await fetchTo(ctx, source, path.join(dir, 'tmux.tar.gz'), signal, onProgress, fetchAsset);
    const out = path.join(dir, 'out');
    if ((await extractTar(ctx.runner, tgz, out)).join('\n') !== 'tmux') throw new Error('The tmux download should hold tmux and nothing else. Nothing was installed.');
    return finish(ctx, 'tmux', path.join(out, 'tmux'), dest, source, signal, onProgress);
  });
}

/** herdr's release binary itself. Ad-hoc signed only: the SHA-256 both herdr.dev and GitHub give is the check. */
export async function installHerdr(ctx: InstallContext, source: Source, signal: AbortSignal, onProgress: OnProgress): Promise<Installed> {
  const dest = await target(ctx, 'herdr');
  return inScratch(ctx, async (dir) => {
    const file = await fetchTo(ctx, source, path.join(dir, 'herdr'), signal, onProgress);
    return finish(ctx, 'herdr', file, dest, source, signal, onProgress);
  });
}

/** gh's zip: bin/gh from it, signed by GitHub and notarized. */
export async function installGh(ctx: InstallContext, source: Source, signal: AbortSignal, onProgress: OnProgress): Promise<Installed> {
  const dest = await target(ctx, 'gh');
  return inScratch(ctx, async (dir) => {
    const zip = await fetchTo(ctx, source, path.join(dir, 'gh.zip'), signal, onProgress);
    const out = path.join(dir, 'out');
    await extractZip(ctx.runner, zip, out);
    const gh = path.join(out, `gh_${source.version}_macOS_arm64/bin/gh`);
    await verifyCode(ctx.runner, 'gh', regular(gh, 'gh'), source.verify);
    return finish(ctx, 'gh', gh, dest, source, signal, onProgress);
  });
}

/**
 * Ollama.app, checked deep, into /Applications when it's writable and has none, else ~/Applications. Never over an
 * Ollama.app that's there: Ollama updates itself.
 */
export function installOllama(ctx: InstallContext, source: Source, signal: AbortSignal, onProgress: OnProgress): Promise<Installed> {
  return inScratch(ctx, async (dir) => {
    const zip = await fetchTo(ctx, source, path.join(dir, 'Ollama.zip'), signal, onProgress);
    const out = path.join(dir, 'out');
    await extractZip(ctx.runner, zip, out);
    const app = path.join(out, 'Ollama.app');
    if (!fs.lstatSync(app, { throwIfNoEntry: false })?.isDirectory()) throw new Error('The Ollama download has no Ollama.app. Nothing was installed.');
    await verifyCode(ctx.runner, 'Ollama', app, source.verify);
    const plist = await ctx.runner.run(['plutil', '-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Contents/Info.plist')], { timeoutMs: RUN_MS });
    const version = plist.stdout.trim();
    if (plist.code !== 0 || !version) throw new Error("The Ollama download has no version. Nothing was installed.");
    signal.throwIfAborted();
    onProgress({ done: source.size, total: source.size, step: 'install' });
    const [system, user] = ctx.appDirs ?? ['/Applications', path.join(os.homedir(), 'Applications')];
    const there = (d: string) => !!fs.lstatSync(path.join(d, 'Ollama.app'), { throwIfNoEntry: false });
    const dest = path.join(writable(system) && !there(system) ? system : user, 'Ollama.app');
    if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new Error(notOurs(dest, await isManaged(ctx.dataDir, 'ollama', dest)));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // ponytail: rename, so the cache and the Applications folder must share a volume (they do on a standard Mac).
    fs.renameSync(app, dest);
    return record(ctx, 'ollama', dest, version);
  });
}

/** Where `tool` goes, refused before anything is downloaded when what's there isn't Setup's (and again before the move). */
async function target(ctx: InstallContext, tool: string): Promise<string> {
  if (!ctx.toolDir) throw new Error(NEEDS_FOLDER);
  const dest = path.join(ctx.toolDir, tool);
  if (fs.lstatSync(dest, { throwIfNoEntry: false }) && !(await isManaged(ctx.dataDir, tool, dest))) throw new Error(notOurs(dest, false));
  return dest;
}

async function inScratch<T>(ctx: InstallContext, f: (dir: string) => Promise<T>): Promise<T> {
  const dir = scratch(ctx.cacheDir);
  try {
    return await f(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function fetchTo(ctx: InstallContext, source: Source, dest: string, signal: AbortSignal, onProgress: OnProgress, fetchAsset = httpsAsset): Promise<string> {
  const total = source.size;
  onProgress({ done: 0, total, step: 'download' });
  await fetchAsset(source, dest, { sha256: source.sha256, size: total, signal, allow: ctx.allow, fetch: ctx.fetch, onProgress: (done) => onProgress({ done, total, step: 'download' }) });
  signal.throwIfAborted();
  onProgress({ done: total, total, step: 'verify' });
  // Again, whatever fetched it: a swapped-in fetch step can't skip the check.
  const st = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size > total || (await hashOf(dest)) !== source.sha256) throw new Error(SHA_MISMATCH);
  return dest;
}

/** `p`, if it's a regular file (not a link, not a folder). */
function regular(p: string, tool: string): string {
  if (!fs.lstatSync(p, { throwIfNoEntry: false })?.isFile()) throw new Error(`The ${tool} download has no ${path.basename(p)} file. Nothing was installed.`);
  return p;
}

const notOurs = (dest: string, managed: boolean) =>
  managed ? `${dest} is already there. Nothing was changed.` : `${dest} already exists and Switchboard didn't put it there. Nothing was changed.`;

/** Runs the checked copy for its version, then moves it into place and records it. */
async function finish(ctx: InstallContext, tool: 'tmux' | 'herdr' | 'gh', file: string, dest: string, source: Source, signal: AbortSignal, onProgress: OnProgress): Promise<Installed> {
  fs.chmodSync(regular(file, tool), 0o755);
  const r = await ctx.runner.run([file, VERSION_ARG[tool] as string], { timeoutMs: RUN_MS });
  const version = r.code === 0 ? parseVersion(tool, r.stdout) : null;
  if (!version) throw new Error(`The downloaded ${tool} didn't run on this Mac. Nothing was installed.`);
  signal.throwIfAborted();
  onProgress({ done: source.size, total: source.size, step: 'install' });
  await place(ctx, tool, file, dest);
  return record(ctx, tool, dest, version);
}

/**
 * Into `dest`: a new file only where there's none (link, which won't replace one that appeared since), or over the
 * managed copy by a rename from beside it, so `dest` is always whole.
 */
async function place(ctx: InstallContext, tool: string, file: string, dest: string): Promise<void> {
  const there = !!fs.lstatSync(dest, { throwIfNoEntry: false });
  if (there && !(await isManaged(ctx.dataDir, tool, dest))) throw new Error(notOurs(dest, false));
  const next = `${dest}.new-${Date.now()}`;
  fs.copyFileSync(file, next, fs.constants.COPYFILE_EXCL);
  try {
    fs.chmodSync(next, 0o755);
    if (there) fs.renameSync(next, dest);
    else fs.linkSync(next, dest);
  } finally {
    fs.rmSync(next, { force: true });
  }
}

async function record(ctx: InstallContext, tool: string, dest: string, version: string): Promise<Installed> {
  const sha256 = await hashOf(dest);
  recordManaged(ctx.dataDir, tool, { path: dest, version, sha256, at: Date.now() });
  return { path: dest, version, sha256 };
}
