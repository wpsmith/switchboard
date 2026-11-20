// Images sent with a reply (spec 6.5 "Images"): saved as PNGs, copied to a remote, listed in the message.
// MOCK: Electron's nativeImage (it only exists inside Electron) for the JPEG-to-PNG case, and a fake
// CommandRunner for copyToRemote's argv. The real ssh round trip is in tests/integration/remote.int.test.ts.
import { afterEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

const CONVERTED = Buffer.from('converted-png');
const fromBuffer = vi.fn((b: Buffer) => ({ isEmpty: () => b.toString() === 'not an image', toPNG: () => CONVERTED }));
vi.mock('electron', () => ({ nativeImage: { createFromBuffer: (b: Buffer) => fromBuffer(b) } }));

const { composeMessage, copyToRemote, saveAttachments } = await import('../../../src/main/send/attachments');

// A real 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const img = (data: Buffer, mime = 'image/png', name = 'shot.png') => ({ name, mime, dataBase64: data.toString('base64') });
const NOW = new Date(2026, 10, 20, 9, 18, 5).getTime(); // local time, like the file names

let tmp: string;
afterEach(() => tmp && fs.rmSync(tmp, { recursive: true, force: true }));
const tmpDir = () => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-att-')));

describe('composeMessage', () => {
  test('the text, then a "Read this image" line per path, with no trailing newline', () => {
    expect(composeMessage('look at these', ['/a/1.png', '/a/2.png'])).toBe('look at these\nRead this image: /a/1.png\nRead this image: /a/2.png');
  });

  test('no images leaves the text as it is', () => {
    expect(composeMessage('line one\nline two', [])).toBe('line one\nline two');
  });

  test('images with no text start with the first image line', () => {
    expect(composeMessage('', ['/a/1.png'])).toBe('Read this image: /a/1.png');
  });
});

describe('saveAttachments', () => {
  test('writes each image as <yyyymmdd-hhmmss>-<n>.png in a folder it creates, and returns absolute paths', async () => {
    const dir = path.join(tmpDir(), 'attachments');
    const paths = await saveAttachments(dir, [img(PNG), img(PNG, 'image/png', 'b.png')], NOW);
    expect(paths).toEqual([path.join(dir, '20261120-091805-1.png'), path.join(dir, '20261120-091805-2.png')]);
    for (const p of paths) expect(fs.readFileSync(p)).toEqual(PNG);
  });

  test('a second send in the same second never overwrites the first one\'s images', async () => {
    const dir = tmpDir();
    await saveAttachments(dir, [img(PNG)], NOW);
    expect(await saveAttachments(dir, [img(PNG)], NOW)).toEqual([path.join(dir, '20261120-091805-2.png')]);
  });

  test('a non-PNG image is converted to PNG with nativeImage', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const [p] = await saveAttachments(tmpDir(), [img(jpeg, 'image/jpeg', 'x.jpg')], NOW);
    expect(fromBuffer).toHaveBeenCalledWith(jpeg);
    expect(p.endsWith('-1.png')).toBe(true);
    expect(fs.readFileSync(p)).toEqual(CONVERTED);
  });

  test('something that is not an image is refused', async () => {
    await expect(saveAttachments(tmpDir(), [img(Buffer.from('not an image'), 'image/gif')], NOW)).rejects.toThrow("isn't an image");
  });
});

describe('copyToRemote', () => {
  function runner(result: RunResult) {
    const calls: { argv: string[]; opts?: { input?: string | Uint8Array; timeoutMs?: number } }[] = [];
    const r: CommandRunner = {
      machine: 'devbox',
      run: async (argv, opts) => (calls.push({ argv, opts }), result),
      stream: () => {
        throw new Error('not used');
      }
    };
    return { r, calls };
  }

  test('pipes the file bytes into cat on the remote and returns the remote path', async () => {
    const file = path.join(tmpDir(), '20261120-091805-1.png');
    fs.writeFileSync(file, PNG);
    const { r, calls } = runner({ code: 0, stdout: '', stderr: '' });
    expect(await copyToRemote(r, file)).toBe('/tmp/switchboard-attachments/20261120-091805-1.png');
    expect(calls).toHaveLength(1);
    expect(calls[0].argv).toEqual(['sh', '-c', 'mkdir -p /tmp/switchboard-attachments && cat > /tmp/switchboard-attachments/20261120-091805-1.png']);
    expect(calls[0].opts?.timeoutMs).toBe(30000);
    expect(Buffer.from(calls[0].opts!.input as Uint8Array)).toEqual(PNG);
  });

  test('a failed copy rejects with what the remote said', async () => {
    const file = path.join(tmpDir(), '20261120-091805-1.png');
    fs.writeFileSync(file, PNG);
    const { r } = runner({ code: 1, stdout: '', stderr: 'No space left on device\n' });
    await expect(copyToRemote(r, file)).rejects.toThrow('No space left on device');
  });

  test('a file name that would need shell quoting is refused', async () => {
    const { r, calls } = runner({ code: 0, stdout: '', stderr: '' });
    await expect(copyToRemote(r, "/tmp/x/it's; rm.png")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
