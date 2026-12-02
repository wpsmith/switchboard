// Images in user messages (thread images): references when a transcript is read, bytes only when one is shown.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, ImageResult, MachineId, ThreadImage } from '../../shared/types';

/** The biggest image the preview shows; a bigger one says so, with Open in Finder for local sessions. */
export const PREVIEW_MAX = 10 * 1024 * 1024;
/** The biggest image ever read, for Open in Finder. */
export const READ_MAX = 100 * 1024 * 1024;
const RUN_MS = 60_000;

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
export const EXT: Record<ImageMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export const NOT_SHOWN = 'Not a PNG, JPEG, GIF or WebP image';
export const TOO_LARGE = 'Image too large to preview';

/** What its bytes say it is, of PNG, JPEG, GIF and WebP; null for anything else. SVG is never shown. */
export function sniff(b: Uint8Array): ImageMime | null {
  const at = (i: number, s: string): boolean => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'image/gif';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  return null;
}

export const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

const PLACEHOLDER = /\[Image #(\d+)\]/g;
/** Newer Claude Code also writes where it keeps a copy of each pasted image. */
export const SOURCE = /^\[Image: source: (.+)\]$/;

/** The line Switchboard sends for each image sent with a reply (send/attachments.ts composeMessage). */
export const SENT = /^Read this image: (\/.*\/\d{8}-\d{6}-\d+\.png)$/gm;

/**
 * A user message's images, numbered by its "[Image #N]" placeholders in order (any more: on from the last; none: 1, 2,
 * ...). Each image block gives its hash, size and type from its decoded bytes, which aren't kept; `at`, the line's byte
 * offset, is where to read it again. With no image blocks, "[Image: source: <path>]" text blocks name the files. Then
 * the images Switchboard sent with it, each on a "Read this image: <path>" line.
 */
export function messageImages(content: unknown, text: string, at?: number): ThreadImage[] {
  const list = Array.isArray(content) ? content : [];
  const blocks = list.filter((b) => b?.type === 'image');
  const paths = list.flatMap((b) => (b?.type === 'text' && typeof b.text === 'string' ? (SOURCE.exec(b.text.trim())?.slice(1) ?? []) : []));
  const nums = [...text.matchAll(PLACEHOLDER)].map((m) => Number(m[1]));
  let next = Math.max(0, ...nums);
  const n = (i: number): number => nums[i] ?? ++next;
  const local = (p: string): Omit<ThreadImage, 'n'> => (path.isAbsolute(p) ? { path: p } : { problem: 'Only image files are shown' });
  const pasted: ThreadImage[] = blocks.length === 0
    ? paths.map((p, i) => ({ n: n(i), ...local(p) }))
    : blocks.map((b, i) => ({ n: n(i), ...(paths.length === blocks.length && path.isAbsolute(paths[i]) && { path: paths[i] }), ...blockRef(b, i, at) }));
  return [...pasted, ...[...text.matchAll(SENT)].map((m, i) => ({ n: n(pasted.length + i), path: m[1] }))];
}

function blockRef(b: { source?: { type?: string; data?: unknown } }, block: number, at?: number): Omit<ThreadImage, 'n'> {
  if (b.source?.type !== 'base64' || typeof b.source.data !== 'string') return { problem: 'Only images saved in the transcript are shown' }; // never a URL
  const buf = Buffer.from(b.source.data, 'base64');
  const mime = sniff(buf);
  return { sha: sha256(buf), bytes: buf.length, ...(at !== undefined && { at, block }), ...(mime ? { mime } : { problem: NOT_SHOWN }) };
}

/** Where a session's images are read: its transcript, on this Mac or through its machine's runner. */
export interface ImageSource {
  machine: MachineId;
  transcriptPath: string;
  runner?: CommandRunner;
}

type Got = { buf: Buffer; mime: ImageMime; file: string } | { why: string; tooLarge?: boolean };

/**
 * The image cache, `<dir>/<sha256>.<ext>`: each image read once, from its transcript line or file (over SSH for a
 * remote session), checked against its hash and type, then kept here until no thread item refers to it.
 */
export class ImageStore {
  constructor(private dir: string) {}

  async preview(ref: ThreadImage, src: ImageSource): Promise<ImageResult> {
    const g = await this.get(ref, src);
    return 'why' in g ? { ok: false, why: g.why, ...(g.tooLarge && { tooLarge: true }) } : { ok: true, mime: g.mime, url: `data:${g.mime};base64,${g.buf.toString('base64')}` };
  }

  /** Its bytes, up to `max`. */
  async get(ref: ThreadImage, src: ImageSource, max = PREVIEW_MAX): Promise<Got> {
    if (ref.problem) return { why: ref.problem };
    if (ref.bytes !== undefined && ref.bytes > max) return { why: TOO_LARGE, tooLarge: true };
    if (ref.sha && ref.mime && ref.mime in EXT) {
      const file = this.file(ref.sha, ref.mime as ImageMime);
      if (fs.existsSync(file)) return { buf: fs.readFileSync(file), mime: ref.mime as ImageMime, file };
    }
    let buf: Buffer;
    try {
      const b = await read(ref, src, max);
      if (typeof b === 'string') return { why: b, ...(b === TOO_LARGE && { tooLarge: true }) };
      buf = b;
    } catch (e) {
      return { why: `Couldn't read this image: ${(e as Error).message}` };
    }
    if (buf.length > max) return { why: TOO_LARGE, tooLarge: true };
    const sha = sha256(buf);
    if (ref.sha && sha !== ref.sha) return { why: 'The transcript changed, and this image is no longer in it' };
    const mime = sniff(buf);
    if (!mime) return { why: NOT_SHOWN };
    const file = this.file(sha, mime);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, buf, { mode: 0o600 });
    return { buf, mime, file };
  }

  /** A file to show in Finder: its source file if it's still there, else its cached copy, however big. Local sessions only. */
  async reveal(ref: ThreadImage, src: ImageSource): Promise<{ file: string } | { why: string }> {
    if (src.machine !== 'local') return { why: 'Open in Finder is for sessions on this Mac' };
    if (ref.path && fs.existsSync(ref.path)) return { file: ref.path };
    const g = await this.get(ref, src, READ_MAX);
    return 'why' in g ? { why: g.why } : { file: g.file };
  }

  /** Deletes the cached images no thread item refers to (retention, removing sessions). */
  prune(keep: Set<string>): number {
    let n = 0;
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const f of names) {
      if (keep.has(f.split('.')[0])) continue;
      fs.rmSync(path.join(this.dir, f), { force: true });
      n++;
    }
    return n;
  }

  private file(sha: string, mime: ImageMime): string {
    return path.join(this.dir, `${sha}.${EXT[mime]}`);
  }
}

/** The image's bytes from its transcript line or file; a string says why not. */
async function read(ref: ThreadImage, src: ImageSource, max: number): Promise<Buffer | string> {
  if (ref.at !== undefined && ref.block !== undefined) {
    const line = await readLine(src, ref.at, Math.ceil(max * 1.4) + 1024 * 1024);
    const data = (JSON.parse(line)?.message?.content ?? []).filter((b: { type?: string }) => b?.type === 'image')[ref.block]?.source?.data;
    return typeof data === 'string' ? Buffer.from(data, 'base64') : 'The transcript changed, and this image is no longer in it';
  }
  if (!ref.path) return 'This image was not saved';
  if (src.machine === 'local') {
    if (fs.statSync(ref.path).size > max) return TOO_LARGE;
    return fs.readFileSync(ref.path);
  }
  const r = await runner(src).run(['sh', '-c', 'head -c "$2" "$1" | base64', 'sh', ref.path, String(max + 1)], { timeoutMs: RUN_MS });
  if (r.code !== 0) return fetchFailed(src, r.stderr);
  return Buffer.from(r.stdout, 'base64');
}

/** The transcript line starting at byte `at`, up to `max` bytes long. */
async function readLine(src: ImageSource, at: number, max: number): Promise<string> {
  if (src.machine !== 'local') {
    const r = await runner(src).run(['sh', '-c', 'tail -c +"$1" "$2" | head -n 1', 'sh', String(at + 1), src.transcriptPath], { timeoutMs: RUN_MS });
    if (r.code !== 0) throw new Error(fetchFailed(src, r.stderr));
    return r.stdout;
  }
  const fd = fs.openSync(src.transcriptPath, 'r');
  try {
    const chunks: Buffer[] = [];
    let pos = at, len = 0;
    for (;;) {
      const chunk = Buffer.alloc(1024 * 1024);
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      const nl = chunk.subarray(0, n).indexOf(0x0a);
      chunks.push(chunk.subarray(0, nl < 0 ? n : nl));
      len += n;
      pos += n;
      if (nl >= 0 || n === 0 || len > max) break;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function runner(src: ImageSource): CommandRunner {
  if (!src.runner) throw new Error(`${src.machine} isn't connected`);
  return src.runner;
}

const fetchFailed = (src: ImageSource, stderr: string): string => `Couldn't fetch it from ${src.machine}${stderr.trim() ? `: ${stderr.trim().split('\n')[0]}` : ''}`;
