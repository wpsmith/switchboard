// Setup's downloads (setup spec 3.6): HTTPS from a short list of hosts, checked on every redirect, hashed as they
// stream, capped at their size, into a fresh scratch folder that the caller removes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Origins a download may come from, redirects included. Tests add their own http://127.0.0.1:<port>. */
export const ALLOW = [
  'https://github.com', 'https://objects.githubusercontent.com', 'https://release-assets.githubusercontent.com',
  'https://herdr.dev', 'https://releases.herdr.dev', 'https://ollama.com', 'https://awscli.amazonaws.com'
];
export const SHA_MISMATCH = "The download's SHA-256 doesn't match. Nothing was installed.";
const TOO_BIG = 'The download is bigger than it should be. Nothing was installed.';
const MAX_REDIRECTS = 5;
const PROGRESS_MS = 250;

export function allowed(url: string, allow = ALLOW): boolean {
  try {
    return allow.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/** GET `url`, following at most 5 redirects by hand, each on `allow`. No credentials: nothing but a User-Agent is sent. */
export async function follow(url: string, o: { allow?: string[]; fetch?: typeof fetch; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> {
  for (let hops = 0; ; hops++) {
    if (!allowed(url, o.allow)) throw new Error(`Won't download from ${origin(url)}: it isn't one of the places Switchboard downloads from. Nothing was downloaded.`);
    const res = await (o.fetch ?? fetch)(url, { redirect: 'manual', credentials: 'omit', signal: o.signal, headers: { 'user-agent': 'Switchboard', ...o.headers } });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!to) return res;
    await res.body?.cancel();
    if (hops === MAX_REDIRECTS) throw new Error(`Too many redirects from ${origin(url)}. Nothing was downloaded.`);
    url = new URL(to, url).href;
  }
}

function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return JSON.stringify(url);
  }
}

export interface DownloadOptions {
  /** Empty: no hash to compare (only awsSource's pkg, whose signature is its check). */
  sha256: string;
  /** At most this many bytes. */
  size?: number;
  signal?: AbortSignal;
  /** Bytes done of total (0: unknown), at most every 250 ms, and once at the end. */
  onProgress?: (done: number, total: number) => void;
  allow?: string[];
  fetch?: typeof fetch;
  /** How long the download may send nothing before it counts as stalled (default 60 s). */
  idleMs?: number;
}

export const STALLED = 'The download stopped. Nothing was installed.';
const IDLE_MS = 60_000;

/** Streams `url` to `dest` (which must not exist), hashing as it goes; rejects, leaving no file, on any mismatch or abort. */
export async function download(url: string, dest: string, o: DownloadOptions): Promise<void> {
  // A stalled connection (sleep, a captive portal) would otherwise leave the row downloading until Cancel.
  const idle = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const awake = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new Error(STALLED)), o.idleMs ?? IDLE_MS);
  };
  awake();
  try {
    await stream(url, dest, { ...o, signal: o.signal ? AbortSignal.any([o.signal, idle.signal]) : idle.signal }, awake);
  } catch (e) {
    throw idle.signal.aborted && !o.signal?.aborted ? new Error(STALLED) : e;
  } finally {
    clearTimeout(timer);
  }
}

async function stream(url: string, dest: string, o: DownloadOptions, awake: () => void): Promise<void> {
  const res = await follow(url, o);
  if (!res.ok || !res.body) throw new Error(`The download failed: ${origin(res.url || url)} answered ${res.status}.`);
  const length = Number(res.headers.get('content-length')) || 0;
  if (o.size !== undefined && length > o.size) throw new Error(TOO_BIG);
  const total = o.size ?? length;
  const fh = await fs.promises.open(dest, 'wx', 0o600);
  const hash = crypto.createHash('sha256');
  let done = 0, shown = 0;
  try {
    for await (const chunk of res.body) {
      awake();
      done += chunk.length;
      if (o.size !== undefined && done > o.size) throw new Error(TOO_BIG);
      hash.update(chunk);
      await fh.write(chunk);
      if (Date.now() - shown >= PROGRESS_MS) {
        shown = Date.now();
        o.onProgress?.(done, total);
      }
    }
    if (o.sha256 && hash.digest('hex') !== o.sha256.toLowerCase()) throw new Error(SHA_MISMATCH);
    o.onProgress?.(done, total);
  } catch (e) {
    await fh.close();
    fs.rmSync(dest, { force: true });
    await res.body.cancel().catch(() => {});
    throw e;
  }
  await fh.close();
}

/** A new empty folder under <cache>/setup/ (mode 700); the caller removes it in `finally`. */
export function scratch(cacheDir: string): string {
  const root = path.join(cacheDir, 'setup');
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'dl-'));
}
