// Core's thread images: image() reads a user item's image from its session's transcript into the image cache,
// imageAction() hands it to the native side (clipboard, save panel, Finder), a remote session that isn't connected
// says why, and retention's prune keeps only the cached images some item refers to.
// MOCK: the classifier and sender are inert fakes, and imageIo records what it is given in place of the clipboard,
// the save panel and Finder (Electron's, which unit tests can't open). The Repo is real, on in-memory SQLite, and the
// transcript and the image cache are real files in a temp folder.
import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import { parseLine, toThreadItems } from '../../src/main/transcript/parse';
import type { Session } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';
import { png, pastedLine } from '../helpers/png';

const RED = png(2, 2, [255, 0, 0]);
const BLUE = png(3, 1, [0, 0, 255]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

let repo: Repo, core: Core, tmp: string, cache: string;
const io = { copied: [] as Buffer[], saved: [] as string[], revealed: [] as string[] };

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-images-'));
  cache = path.join(tmp, 'images');
  const transcript = path.join(tmp, 'transcripts', 's1.jsonl');
  fs.mkdirSync(path.dirname(transcript));
  const line = pastedLine('u1', '[Image #13] [Image #14] look', [RED, BLUE]).replace('sess-img', 's1');
  fs.writeFileSync(transcript, `${line}\n`);
  const local: Session = { id: 's1', machine: 'local', name: 'keeper', cwd: '/tmp/keeper', transcriptPath: transcript, pid: null, status: 'ended', target: { kind: 'none' }, muted: false, lastActivity: 1_000 };
  const remote: Session = { ...local, id: 's2', machine: 'api-7a', name: 'far' };
  repo = new Repo(openDb(':memory:'));
  repo.upsertSession(local);
  repo.upsertSession(remote);
  const [item] = toThreadItems([parseLine(line, 0)!], 's1');
  repo.addItems([item, { ...item, id: 'u2', sessionId: 's2' }]);
  // Left from before: one cached image an item refers to, one none does
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, `${sha(BLUE)}.png`), BLUE);
  fs.writeFileSync(path.join(cache, `${'0'.repeat(64)}.png`), RED);
  Object.assign(io, { copied: [], saved: [], revealed: [] });
  core = new Core({
    repo,
    settings: tempSettings(tmp),
    runners: new Map(),
    sender: new Sender({ runnerFor: () => undefined as never, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: async () => null, minModelChars: 10, idGen: () => 'x' }),
    classifier: { status: () => 'model' },
    pollMs: 60_000,
    now: () => 5_000,
    projectsDir: path.join(tmp, 'projects'),
    imagesDir: cache,
    imageIo: {
      copy: async (b) => (io.copied.push(b), true),
      save: async (name) => (io.saved.push(name), true),
      reveal: (f) => void io.revealed.push(f)
    }
  });
  await core.start();
});

afterEach(async () => {
  await core.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("start's prune keeps the cached images an item refers to and deletes the rest", () => {
  expect(fs.readdirSync(cache)).toEqual([`${sha(BLUE)}.png`]);
});

test('image reads a local item\'s image from its transcript as a PNG data URL, and caches it by hash', async () => {
  expect(await core.api.image('u1', 0)).toEqual({ ok: true, mime: 'image/png', url: `data:image/png;base64,${RED.toString('base64')}` });
  expect(fs.readFileSync(path.join(cache, `${sha(RED)}.png`))).toEqual(RED);
  expect(await core.api.image('u1', 5)).toEqual({ ok: false, why: 'This image is no longer here' });
  expect(await core.api.image('nope', 0)).toEqual({ ok: false, why: 'This image is no longer here' });
});

test("a remote session's image not cached yet says its machine isn't connected; a cached one still shows", async () => {
  expect(await core.api.image('u2', 0)).toEqual({ ok: false, why: expect.stringMatching(/api-7a isn't connected/) });
  expect(await core.api.image('u2', 1)).toMatchObject({ ok: true, mime: 'image/png' }); // BLUE, cached before
});

test('imageAction copies, saves as "Image N.png" and reveals the cached copy; Open in Finder is local only', async () => {
  expect(await core.api.imageAction('u1', 0, 'copy')).toBeNull();
  expect(io.copied).toEqual([RED]);
  expect(await core.api.imageAction('u1', 1, 'save')).toBeNull();
  expect(io.saved).toEqual(['Image 14.png']);
  expect(await core.api.imageAction('u1', 0, 'reveal')).toBeNull();
  expect(io.revealed).toEqual([path.join(cache, `${sha(RED)}.png`)]);
  expect(await core.api.imageAction('u2', 1, 'reveal')).toMatch(/this Mac/);
});
