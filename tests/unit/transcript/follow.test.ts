// Transcript follower unit tests. No mocks: LocalFollower watches a real temp file, and
// RemoteFollower runs real `tail` through LocalRunner (the same CommandRunner SshRunner wraps).
import { afterEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalRunner } from '../../../src/main/exec/runner';
import { LineBuffer, LocalFollower, RemoteFollower } from '../../../src/main/transcript/follow';

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

// RemoteFollower's first data waits on `tail` starting, which took 1.6 s at load 130; the wait is for the condition,
// so a generous deadline costs nothing when the Mac is idle.
async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function tempFile(initial = ''): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-test-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, initial);
  return file;
}

describe('LineBuffer', () => {
  test('returns complete lines and holds the rest', () => {
    const buf = new LineBuffer();
    expect(buf.push('{"a":1}\n{"b":')).toEqual(['{"a":1}']);
    expect(buf.pendingBytes).toBe(5);
    expect(buf.push('2}\n')).toEqual(['{"b":2}']);
    expect(buf.pendingBytes).toBe(0);
  });

  test('counts pending multi-byte text in bytes', () => {
    const buf = new LineBuffer();
    expect(buf.push('×😀')).toEqual([]);
    expect(buf.pendingBytes).toBe(6);
  });

  test('a push split across a multi-byte character still yields correct text', () => {
    const buf = new LineBuffer();
    const s = 'a😀b\n';
    expect(buf.push(s.slice(0, 2))).toEqual([]); // ends on the emoji's high surrogate
    expect(buf.push(s.slice(2))).toEqual(['a😀b']);
  });
});

type Emit = { lines: string[]; offset: number };

type Follower = { start(): void; stop(): void };
const kinds: [string, (file: string, offset: number, on: (l: string[], o: number) => void) => Follower][] = [
  ['LocalFollower', (f, o, on) => new LocalFollower(f, o, on)],
  ['RemoteFollower', (f, o, on) => new RemoteFollower(new LocalRunner(), f, o, on)],
];

describe.each(kinds)('%s', { timeout: 30_000 }, (_name, make) => {
  function follow(file: string, offset: number): { got: string[]; last: () => Emit | undefined } {
    const emits: Emit[] = [];
    const f = make(file, offset, (lines, o) => emits.push({ lines, offset: o }));
    f.start();
    cleanups.push(() => f.stop());
    return { get got() { return emits.flatMap((e) => e.lines); }, last: () => emits.at(-1) };
  }

  test('two full lines with multi-byte text: newOffset is the file size in bytes', async () => {
    const file = tempFile();
    const r = follow(file, 0);
    const text = '{"t":"3×4"}\n{"t":"😀"}\n';
    fs.appendFileSync(file, text);
    await waitFor(() => r.got.length === 2);
    expect(r.got).toEqual(['{"t":"3×4"}', '{"t":"😀"}']);
    expect(r.last()!.offset).toBe(bytes(text));
    expect(r.last()!.offset).toBe(fs.statSync(file).size);
  });

  test('a line still being written is held; the offset stops at the last newline', async () => {
    const file = tempFile();
    const r = follow(file, 0);
    fs.appendFileSync(file, '{"a":1}\n{"b":');
    await waitFor(() => r.got.length === 1);
    expect(r.got).toEqual(['{"a":1}']);
    expect(r.last()!.offset).toBe(bytes('{"a":1}\n'));
    fs.appendFileSync(file, '2}\n');
    await waitFor(() => r.got.length === 2);
    expect(r.got).toEqual(['{"a":1}', '{"b":2}']);
    expect(r.last()!.offset).toBe(bytes('{"a":1}\n{"b":2}\n'));
  });

  test('a write that splits a multi-byte character still yields correct text', async () => {
    const file = tempFile();
    const r = follow(file, 0);
    // A first line, once emitted, says the follower is live, so the two halves below are two reads, not one.
    fs.appendFileSync(file, '{"w":0}\n');
    await waitFor(() => r.got.length === 1);
    const all = Buffer.from('{"t":"😀"}\n', 'utf8');
    fs.appendFileSync(file, all.subarray(0, 8)); // ends two bytes into the emoji
    await new Promise((res) => setTimeout(res, 50));
    fs.appendFileSync(file, all.subarray(8));
    await waitFor(() => r.got.length === 2);
    expect(r.got).toEqual(['{"w":0}', '{"t":"😀"}']);
    expect(r.last()!.offset).toBe(bytes('{"w":0}\n') + all.length);
  });

  test('started at a non-zero offset, it never emits earlier lines', async () => {
    const before = '{"x":"×"}\n{"y":1}\n';
    const file = tempFile(before);
    const r = follow(file, bytes(before));
    fs.appendFileSync(file, '{"z":2}\n');
    await waitFor(() => r.got.length >= 1);
    await new Promise((res) => setTimeout(res, 50));
    expect(r.got).toEqual(['{"z":2}']);
    expect(r.last()!.offset).toBe(bytes(before + '{"z":2}\n'));
  });

  test('emits nothing after stop()', async () => {
    const file = tempFile();
    const emits: string[] = [];
    const f = make(file, 0, (lines) => emits.push(...lines));
    f.start();
    fs.appendFileSync(file, 'one\n');
    await waitFor(() => emits.length === 1);
    f.stop();
    fs.appendFileSync(file, 'two\n');
    await new Promise((res) => setTimeout(res, 100));
    expect(emits).toEqual(['one']);
  });
});
