// Thread images: image references read from user lines, the media-type allowlist, the size cap, and the
// content-addressed cache that reads each image back from its transcript line (locally, or through a runner).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { GONE, ImageStore, joinSources, messageImages, NOT_SHOWN, PREVIEW_MAX, sniff, TOO_LARGE } from '../../../src/main/transcript/images';
import { importAll } from '../../../src/main/transcript/import';
import { AskDetector } from '../../../src/main/asks/detector';
import { parseLine, toThreadItems } from '../../../src/main/transcript/parse';
import { LocalRunner } from '../../../src/main/exec/runner';
import { Repo } from '../../../src/main/store/repo';
import { openDb } from '../../../src/main/store/db';
import { png, pastedLine, sourceLine } from '../../helpers/png';

const RED = png(2, 2, [255, 0, 0]);
const BLUE = png(3, 1, [0, 0, 255]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('sniff: only PNG, JPEG, GIF and WebP', () => {
  it('knows each by its bytes', () => {
    expect(sniff(RED)).toBe('image/png');
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniff(Buffer.from('GIF89a\x01\x00'))).toBe('image/gif');
    expect(sniff(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
  });
  it('turns down SVG and anything else, whatever the block says it is', () => {
    expect(sniff(SVG)).toBeNull();
    expect(sniff(Buffer.from('hello'))).toBeNull();
    expect(sniff(Buffer.alloc(0))).toBeNull();
  });
});

describe('messageImages', () => {
  const content = (text: string, ...imgs: Buffer[]) => JSON.parse(pastedLine('u1', text, imgs)).message.content;

  it('numbers image blocks by their placeholders, keeping hash, size, type and where to read them, never the data', () => {
    const text = '[Image #13] [Image #14] The verbiage here is not formatted properly.';
    const refs = messageImages(content(text, RED, BLUE), text, 4096);
    expect(refs).toEqual([
      { n: 13, sha: sha(RED), bytes: RED.length, mime: 'image/png', at: 4096, block: 0 },
      { n: 14, sha: sha(BLUE), bytes: BLUE.length, mime: 'image/png', at: 4096, block: 1 }
    ]);
    expect(JSON.stringify(refs)).not.toContain(RED.toString('base64'));
  });

  it('numbers images with no placeholder 1, 2, ..., or on from the last placeholder', () => {
    expect(messageImages(content('look', RED, BLUE), 'look').map((r) => r.n)).toEqual([1, 2]);
    expect(messageImages(content('[Image #3] and', RED, BLUE), '[Image #3] and').map((r) => r.n)).toEqual([3, 4]);
  });

  it('marks an SVG (or any non-image) block as not shown, and never reads a URL source', () => {
    const [svg] = messageImages(content('x', SVG), 'x');
    expect(svg.problem).toBe(NOT_SHOWN);
    const [url] = messageImages([{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }], '');
    expect(url).toEqual({ n: 1, problem: expect.stringMatching(/saved in the transcript/) });
  });

  it('takes "[Image: source: <path>]" blocks as files when there are no image blocks, and only absolute paths', () => {
    const c = [{ type: 'text', text: '[Image #2] see' }, { type: 'text', text: '[Image: source: /tmp/cc/images/2.png]' }, { type: 'text', text: '[Image: source: images/3.png]' }];
    expect(messageImages(c, '[Image #2] see')).toEqual([{ n: 2, path: '/tmp/cc/images/2.png' }, { n: 3, problem: expect.any(String) }]);
  });

  it('finds the images Switchboard sent with a reply, one per "Read this image" line', () => {
    const text = 'what is this?\nRead this image: /data/attachments/20261201-101500-1.png\nRead this image: /tmp/switchboard-attachments/20261201-101500-2.png';
    expect(messageImages(text, text)).toEqual([
      { n: 1, path: '/data/attachments/20261201-101500-1.png' },
      { n: 2, path: '/tmp/switchboard-attachments/20261201-101500-2.png' }
    ]);
  });
});

describe('parseLine and toThreadItems', () => {
  it("keep a user message's text and image references, and the source lines aren't its text", () => {
    const line = JSON.parse(pastedLine('u1', '[Image #1] what is this?', [RED]));
    line.message.content.push({ type: 'text', text: '[Image: source: /tmp/cc/images/1.png]' });
    const e = parseLine(JSON.stringify(line), 100)!;
    expect(e.text).toBe('[Image #1] what is this?');
    const [item] = toThreadItems([e], 'sess-img');
    expect(item).toMatchObject({ kind: 'user', text: '[Image #1] what is this?', images: [{ n: 1, sha: sha(RED), at: 100, block: 0, path: '/tmp/cc/images/1.png' }] });
    expect(JSON.stringify(item)).not.toContain(RED.toString('base64'));
  });

  it('give an agent or text-only user item no images', () => {
    const [item] = toThreadItems([parseLine(JSON.stringify({ type: 'user', uuid: 'u2', promptSource: 'typed', message: { content: 'plain' } }))!], 's');
    expect(item.images).toBeUndefined();
  });
});

describe('the store keeps image references, not data', () => {
  it('round-trips them and lists their hashes', () => {
    const repo = new Repo(openDb(':memory:'));
    const [item] = toThreadItems([parseLine(pastedLine('u1', '[Image #1] hi', [RED]), 0)!], 'sess-img');
    repo.addItems([item]);
    expect(repo.item('u1')?.images).toEqual(item.images);
    expect(repo.imageShas()).toEqual(new Set([sha(RED)]));
    const row = repo.db.prepare("SELECT images FROM items WHERE id = 'u1'").get() as { images: string };
    expect(row.images).not.toContain(RED.toString('base64'));
  });
});

describe('ImageStore', () => {
  let dir: string, transcript: string, store: ImageStore;
  const refsAt = () => {
    const lines = fs.readFileSync(transcript, 'utf8').split('\n');
    const at = Buffer.byteLength(lines[0], 'utf8') + 1;
    return parseLine(lines[1], at)!.images;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-images-'));
    transcript = path.join(dir, 'sess-img.jsonl');
    const first = JSON.stringify({ type: 'user', uuid: 'u0', promptSource: 'typed', message: { content: 'héllo first ✓' } });
    fs.writeFileSync(transcript, `${first}\n${pastedLine('u1', '[Image #1] [Image #2]', [RED, BLUE])}\n`);
    store = new ImageStore(path.join(dir, 'cache'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads an image back from its transcript line, as a PNG data URL, and caches it by its hash', async () => {
    const [, blue] = refsAt();
    const r = await store.preview(blue, { machine: 'local', transcriptPath: transcript });
    expect(r).toEqual({ ok: true, mime: 'image/png', url: `data:image/png;base64,${BLUE.toString('base64')}` });
    expect(fs.readFileSync(path.join(dir, 'cache', `${sha(BLUE)}.png`))).toEqual(BLUE);
    fs.rmSync(transcript);
    expect((await store.preview(blue, { machine: 'local', transcriptPath: transcript })).ok).toBe(true); // from the cache
  });

  it('says so when the transcript changed under it (the hash no longer matches)', async () => {
    const [red] = refsAt();
    fs.writeFileSync(transcript, `${'x'.repeat(red.at!)}\n${pastedLine('u1', '[Image #1]', [BLUE])}\n`);
    const r = await store.preview({ ...red, at: red.at! + 1 }, { machine: 'local', transcriptPath: transcript });
    expect(r).toEqual({ ok: false, why: expect.stringMatching(/no longer in it/) });
  });

  it('caps the preview: a bigger image says it is too large, unread', async () => {
    const [red] = refsAt();
    expect(await store.preview({ ...red, bytes: PREVIEW_MAX + 1 }, { machine: 'local', transcriptPath: '/nowhere' })).toEqual({ ok: false, why: TOO_LARGE, tooLarge: true });
    const big = path.join(dir, 'big.png');
    fs.writeFileSync(big, Buffer.concat([RED, Buffer.alloc(PREVIEW_MAX)]));
    expect(await store.preview({ n: 1, path: big }, { machine: 'local', transcriptPath: '' })).toMatchObject({ ok: false, tooLarge: true });
  });

  it('never serves a file that is not a PNG, JPEG, GIF or WebP, whatever its name', async () => {
    const f = path.join(dir, 'x.png');
    fs.writeFileSync(f, SVG);
    expect(await store.preview({ n: 1, path: f }, { machine: 'local', transcriptPath: '' })).toEqual({ ok: false, why: NOT_SHOWN });
    expect(fs.existsSync(path.join(dir, 'cache'))).toBe(false);
  });

  it('fetches a remote session\'s image through its runner, and says why when the machine is offline', async () => {
    const [red] = refsAt();
    // The "remote" is this Mac through a real runner: the same tail and head a machine over SSH runs.
    const runner = Object.assign(new LocalRunner(), { machine: 'api-7a' });
    expect(await store.preview(red, { machine: 'api-7a', transcriptPath: transcript, runner })).toMatchObject({ ok: true, mime: 'image/png' });
    const fresh = new ImageStore(path.join(dir, 'cache2'));
    expect(await fresh.preview(red, { machine: 'api-7a', transcriptPath: transcript })).toEqual({ ok: false, why: expect.stringMatching(/api-7a isn't connected/) });
    const f = path.join(dir, 'sent.png');
    fs.writeFileSync(f, BLUE);
    expect(await fresh.preview({ n: 1, path: f }, { machine: 'api-7a', transcriptPath: '', runner })).toMatchObject({ ok: true });
  }, 30_000); // real shell commands: slow on a loaded Mac

  it('Open in Finder gives a local file (its source, else its cached copy); not for remote sessions', async () => {
    const [red] = refsAt();
    expect(await store.reveal(red, { machine: 'local', transcriptPath: transcript })).toEqual({ file: path.join(dir, 'cache', `${sha(RED)}.png`) });
    expect(await store.reveal(red, { machine: 'api-7a', transcriptPath: transcript })).toEqual({ why: expect.stringMatching(/this Mac/) });
  });

  it('prune deletes the cached images no item refers to', async () => {
    const [red, blue] = refsAt();
    for (const r of [red, blue]) await store.preview(r, { machine: 'local', transcriptPath: transcript });
    expect(store.prune(new Set([sha(RED)]))).toBe(1);
    expect(fs.readdirSync(path.join(dir, 'cache'))).toEqual([`${sha(RED)}.png`]);
  });
});

describe('joinSources: a later "[Image: source:]" line names the files of a typed message\'s images', () => {
  const T = '[Image #13] [Image #14] look';
  it('numbers each file by its name when the message has that placeholder', () => {
    expect(joinSources({ text: T }, ['/tmp/cc/images/14.png', '/tmp/cc/images/13.png'])).toEqual([{ n: 14, path: '/tmp/cc/images/14.png' }, { n: 13, path: '/tmp/cc/images/13.png' }]);
  });
  it('else by order, onto the placeholders, then on from the last', () => {
    expect(joinSources({ text: T }, ['/tmp/a.png', '/tmp/b.png', '/tmp/c.png']).map((x) => [x.n, x.path])).toEqual([[13, '/tmp/a.png'], [14, '/tmp/b.png'], [15, '/tmp/c.png']]);
  });
  it('gives an image read from its block the file as a fallback, keeping the block', () => {
    const img = { n: 13, sha: 'abc', mime: 'image/png', at: 0, block: 0 };
    expect(joinSources({ text: T, images: [img] }, ['/tmp/cc/images/13.png'])).toEqual([{ ...img, path: '/tmp/cc/images/13.png' }]);
  });
  it('changes nothing for relative paths or files it already has (null)', () => {
    expect(joinSources({ text: T }, ['images/13.png'])).toBeNull();
    expect(joinSources({ text: T, images: [{ n: 13, path: '/x/13.png' }] }, ['/y/13.png'])).toBeNull();
  });
  it('parseLine keeps a meta line\'s files as its sources, and it is no user message', () => {
    const e = parseLine(sourceLine('m1', 'u1', ['/tmp/cc/images/13.png', '/tmp/cc/images/14.png']))!;
    expect(e.sources).toEqual(['/tmp/cc/images/13.png', '/tmp/cc/images/14.png']);
    expect(toThreadItems([e], 's')).toEqual([]);
  });
});

describe('both transcript shapes, through the importer and the store', () => {
  let dir: string, repo: Repo, store: ImageStore;
  const detector = () => new AskDetector({ classify: async () => null, minModelChars: 1, idGen: () => 'ask' });
  const write = (lines: string[]): string => {
    const f = path.join(dir, 'projects', '-Users-me-proj', 'sess-img.jsonl');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, lines.join('\n') + '\n');
    return f;
  };
  const files = (...bufs: Buffer[]) => bufs.map((b, i) => {
    const f = path.join(dir, 'cc', 'images', `${13 + i}.png`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, b);
    return f;
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-shapes-'));
    repo = new Repo(openDb(':memory:'));
    store = new ImageStore(path.join(dir, 'cache'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('placeholders only, then a meta line with the files: the images come from the files', async () => {
    const [f13, f14] = files(RED, BLUE);
    const t = write([JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, promptSource: 'typed', timestamp: '2026-12-01T10:00:00.000Z', cwd: '/Users/me/proj', message: { content: '[Image #13] [Image #14] look' } }), sourceLine('m1', 'u1', [f13, f14])]);
    await importAll(path.join(dir, 'projects'), repo, detector(), Date.now());
    const item = repo.item('u1')!;
    expect(item.images).toEqual([{ n: 13, path: f13 }, { n: 14, path: f14 }]);
    const src = { machine: 'local' as const, transcriptPath: t };
    expect(await store.preview(item.images![1], src)).toMatchObject({ ok: true, url: `data:image/png;base64,${BLUE.toString('base64')}` });
    fs.rmSync(f13); // /tmp wiped by a restart
    expect(await store.preview(item.images![0], src)).toEqual({ ok: false, why: GONE });
  });

  it('image blocks and a meta line: the block is read first, the file only when the block is gone', async () => {
    const [f13] = files(RED);
    const t = write([pastedLine('u1', '[Image #13] look', [RED]), sourceLine('m1', 'u1', [f13])]);
    await importAll(path.join(dir, 'projects'), repo, detector(), Date.now());
    const [img] = repo.item('u1')!.images!;
    expect(img).toMatchObject({ n: 13, sha: sha(RED), block: 0, path: f13 });
    fs.rmSync(f13);
    expect(await store.preview(img, { machine: 'local', transcriptPath: t })).toMatchObject({ ok: true }); // from the block
    const other = new ImageStore(path.join(dir, 'cache2'));
    fs.writeFileSync(f13, RED);
    fs.writeFileSync(t, 'x\n'); // the transcript rewritten: the block is gone
    expect(await other.preview(img, { machine: 'local', transcriptPath: t })).toMatchObject({ ok: true }); // from the file
    fs.rmSync(f13);
    expect(await new ImageStore(path.join(dir, 'cache3')).preview(img, { machine: 'local', transcriptPath: t })).toEqual({ ok: false, why: GONE });
  });
});
