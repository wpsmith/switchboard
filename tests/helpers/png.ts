// Generated test images: a w×h PNG of one colour, so no real screenshot is ever a fixture.
import zlib from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function png(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A typed user line with these images pasted, as Claude Code writes it: the text with its placeholders, then the image blocks. */
export function pastedLine(uuid: string, text: string, images: Buffer[], mediaType = 'image/png'): string {
  const content = [{ type: 'text', text }, ...images.map((b) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data: b.toString('base64') } }))];
  return JSON.stringify({ type: 'user', uuid, parentUuid: null, timestamp: '2026-12-01T10:00:00.000Z', sessionId: 'sess-img', cwd: '/Users/me/proj', promptSource: 'typed', message: { role: 'user', content } });
}

/** The meta line Claude Code writes after a pasted message: one "[Image: source: <path>]" text block per image. */
export function sourceLine(uuid: string, parentUuid: string | null, paths: string[]): string {
  const content = paths.map((p) => ({ type: 'text', text: `[Image: source: ${p}]` }));
  return JSON.stringify({ type: 'user', uuid, parentUuid, isMeta: true, timestamp: '2026-12-01T10:00:01.000Z', sessionId: 'sess-img', cwd: '/Users/me/proj', message: { role: 'user', content } });
}
