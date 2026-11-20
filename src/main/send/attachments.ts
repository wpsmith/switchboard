// Images sent with a reply (spec 6.5 "Images"). A pasted image path is not attached by Claude Code
// (docs/superpowers/spikes/2026-11-19-findings.md, "Images"), so each path goes on its own "Read this image" line.
import { nativeImage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { CommandRunner, ImageUpload } from '../../shared/types';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const REMOTE_DIR = '/tmp/switchboard-attachments';
const pad = (n: number): string => String(n).padStart(2, '0');

/** Writes each image as `<dir>/<yyyymmdd-hhmmss>-<n>.png` (local time, n from 1 and never reusing a file), converting non-PNGs. */
export async function saveAttachments(dir: string, images: ImageUpload[], now: number): Promise<string[]> {
  const d = new Date(now);
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const paths: string[] = [];
  let n = 0;
  for (const img of images) {
    let data: Buffer = Buffer.from(img.dataBase64, 'base64');
    if (!data.subarray(0, 8).equals(PNG_MAGIC)) {
      const ni = nativeImage.createFromBuffer(data);
      if (ni.isEmpty()) throw new Error(`${img.name} isn't an image the app can read`);
      data = ni.toPNG();
    }
    // 'wx': a second send in the same second takes the next n instead of overwriting an image Claude may not have read yet.
    for (;;) {
      const p = path.resolve(dir, `${stamp}-${++n}.png`);
      try {
        await fs.writeFile(p, data, { mode: 0o600, flag: 'wx' });
        paths.push(p);
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }
  return paths;
}

/** Copies a saved image to the remote over its runner (stdin into `cat`, nothing installed); returns the remote path. */
export async function copyToRemote(runner: CommandRunner, localPath: string): Promise<string> {
  const name = path.basename(localPath);
  if (!/^[\w.-]+$/.test(name)) throw new Error(`Unsafe attachment name: ${name}`); // it goes into the sh -c line unquoted
  const remote = `${REMOTE_DIR}/${name}`;
  const input = await fs.readFile(localPath);
  const r = await runner.run(['sh', '-c', `mkdir -p ${REMOTE_DIR} && cat > ${remote}`], { input, timeoutMs: 30000 });
  if (r.code !== 0) throw new Error(`Couldn't copy ${name} to ${runner.machine}: ${r.stderr.trim()}`);
  return remote;
}

/** The text, then a line per image, with no trailing newline. */
export function composeMessage(text: string, paths: string[]): string {
  return [...(text ? [text] : []), ...paths.map((p) => `Read this image: ${p}`)].join('\n');
}
