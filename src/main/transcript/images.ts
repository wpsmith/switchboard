// Images in user messages (thread images): references when a transcript is read, bytes only when one is shown.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CommandRunner, ImageResult, MachineId, ThreadImage, ThreadItem } from '../../shared/types';
import type { Repo } from '../store/repo';
import type { TranscriptEntry } from './parse';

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
  const paths = sourcePaths(list);
  const nums = [...text.matchAll(PLACEHOLDER)].map((m) => Number(m[1]));
  let next = Math.max(0, ...nums);
  const n = (i: number): number => nums[i] ?? ++next;
  const local = (p: string): Omit<ThreadImage, 'n'> => (path.isAbsolute(p) ? { path: p } : { problem: 'Only image files are shown' });
  const pasted: ThreadImage[] = blocks.length === 0
    ? paths.map((p, i) => ({ n: n(i), ...local(p) }))
    : blocks.map((b, i) => ({ n: n(i), ...(paths.length === blocks.length && path.isAbsolute(paths[i]) && { path: paths[i] }), ...blockRef(b, i, at) }));
  return [...pasted, ...[...text.matchAll(SENT)].map((m, i) => ({ n: n(pasted.length + i), path: m[1] }))];
}

/** The files of a line's "[Image: source: <path>]" text blocks, in order. */
export const sourcePaths = (content: unknown[]): string[] =>
  content.flatMap((b: any) => (b?.type === 'text' && typeof b.text === 'string' ? (SOURCE.exec(b.text.trim())?.slice(1) ?? []) : []));

/**
 * A typed message's images with the files a later meta line names ("[Image: source: <path>]", Claude Code writes it
 * after the message). Each file goes to the image its name numbers ("…/images/13.png" is Image #13) when the message
 * has that placeholder or image, else to the placeholders in order. An image already read from its block keeps that
 * block first and gets the file as a fallback. Null when nothing changes.
 */
export function joinSources(item: Pick<ThreadItem, 'text' | 'images'>, paths: string[]): ThreadImage[] | null {
  const images = (item.images ?? []).map((x) => ({ ...x }));
  const nums = [...new Set([...[...item.text.matchAll(PLACEHOLDER)].map((m) => Number(m[1])), ...images.map((x) => x.n)])];
  let changed = false, next = Math.max(0, ...nums);
  paths.forEach((p, i) => {
    if (!path.isAbsolute(p)) return;
    const named = Number(/(\d+)\.\w+$/.exec(p)?.[1]);
    const n = nums.includes(named) ? named : (nums[i] ?? ++next);
    const img = images.find((x) => x.n === n);
    if (img?.path) return;
    if (img) delete img.problem; // a URL or SVG block: the file may still be one we can show
    if (img) img.path = p;
    else images.push({ n, path: p });
    changed = true;
  });
  return changed ? images : null;
}

/**
 * Joins a meta line's source files onto the typed message it belongs to: its parent, else (no parent stored) the
 * session's newest item when that is a user message. True when that message's images changed.
 */
export function joinSourceLine(repo: Pick<Repo, 'item' | 'thread' | 'setImages'>, entry: Pick<TranscriptEntry, 'sources' | 'parentUuid'>, sessionId: string): boolean {
  if (!entry.sources?.length) return false;
  const parent = entry.parentUuid ? repo.item(entry.parentUuid) : null;
  const item = parent?.kind === 'user' ? parent : parent ? null : repo.thread(sessionId, 1).find((i) => i.kind === 'user');
  const images = item && joinSources(item, entry.sources);
  if (!item || !images) return false;
  repo.setImages(item.id, images);
  return true;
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
    const block = ref.at !== undefined && ref.block !== undefined && !ref.problem;
    if (!block && !ref.path) return { why: ref.problem ?? 'This image was not saved' };
    if (block && ref.bytes !== undefined && ref.bytes > max) return { why: TOO_LARGE, tooLarge: true };
    if (ref.sha && ref.mime && ref.mime in EXT) {
      const file = this.file(ref.sha, ref.mime as ImageMime);
      if (fs.existsSync(file)) return { buf: fs.readFileSync(file), mime: ref.mime as ImageMime, file };
    }
    // The transcript's own image block first; then the file Claude Code kept (often under /tmp, gone after a restart).
    let why = '';
    for (const from of [block && fromBlock, ref.path && fromFile]) {
      if (!from) continue;
      let buf: Buffer | string;
      try {
        buf = await from(ref, src, max);
      } catch (e) {
        buf = `Couldn't read this image: ${(e as Error).message}`;
      }
      if (typeof buf !== 'string' && buf.length > max) buf = TOO_LARGE;
      if (buf === TOO_LARGE) return { why: TOO_LARGE, tooLarge: true };
      if (typeof buf === 'string') {
        why = buf;
        continue;
      }
      const mime = sniff(buf);
      if (!mime) {
        why = NOT_SHOWN;
        continue;
      }
      const file = this.file(sha256(buf), mime);
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, buf, { mode: 0o600 });
      return { buf, mime, file };
    }
    return { why };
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

const CHANGED = 'The transcript changed, and this image is no longer in it';
export const GONE = 'This image is no longer on disk';

/** The image's bytes from its block in its transcript line, checked against its hash; a string says why not. */
async function fromBlock(ref: ThreadImage, src: ImageSource, max: number): Promise<Buffer | string> {
  const line = await readLine(src, ref.at!, Math.ceil(max * 1.4) + 1024 * 1024);
  let data: unknown;
  try {
    data = (JSON.parse(line)?.message?.content ?? []).filter((b: { type?: string }) => b?.type === 'image')[ref.block!]?.source?.data;
  } catch {
    return CHANGED;
  }
  if (typeof data !== 'string') return CHANGED;
  const buf = Buffer.from(data, 'base64');
  return ref.sha && sha256(buf) !== ref.sha ? CHANGED : buf;
}

/** The image's bytes from its file, on this Mac or over SSH; a string says why not. */
async function fromFile(ref: ThreadImage, src: ImageSource, max: number): Promise<Buffer | string> {
  const p = ref.path!;
  if (src.machine === 'local') {
    if (!fs.existsSync(p)) return GONE;
    if (fs.statSync(p).size > max) return TOO_LARGE;
    return fs.readFileSync(p);
  }
  const r = await runner(src).run(['sh', '-c', '[ -f "$1" ] || exit 3; head -c "$2" "$1" | base64', 'sh', p, String(max + 1)], { timeoutMs: RUN_MS });
  if (r.code === 3) return GONE;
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
