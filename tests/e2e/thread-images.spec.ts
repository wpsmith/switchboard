// Thread images: a user message's "[Image #N]" placeholders are chips with thumbnails; a chip opens the preview,
// ← and → step through the message's images, Esc closes it and focus goes back to the chip. The images are two
// generated PNGs in a temp transcript; the thread items hold references to them, never their data.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); it reads each image from the transcript with the real
// ImageStore, as Core does.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, openAgent, type FakeApp } from './app';
import { png, pastedLine } from '../helpers/png';
import { parseLine, toThreadItems } from '../../src/main/transcript/parse';
import { PREVIEW_MAX } from '../../src/main/transcript/images';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const RED = png(480, 300, [220, 40, 40]);
const BLUE = png(300, 480, [40, 80, 220]);
const B64 = [RED, BLUE].map((b) => b.toString('base64'));
const TEXT = '[Image #13] [Image #14] The verbiage here is not formatted properly.';
let f: FakeApp, dir: string;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-images-'));
  const transcript = path.join(dir, `${CLAYMORE}.jsonl`);
  const first = JSON.stringify({ type: 'user', uuid: 'img-0', promptSource: 'typed', message: { content: 'before' } });
  const line = pastedLine('img-1', TEXT, [RED, BLUE]).replace('sess-img', CLAYMORE);
  fs.writeFileSync(transcript, `${first}\n${line}\n`);
  // The thread items as the app makes them: the real parser, at the line's byte offset.
  const [item] = toThreadItems([parseLine(line, Buffer.byteLength(first) + 1)!], CLAYMORE);
  const big = { ...item, id: 'img-big', ts: item.ts + 1000, text: '[Image #1] a huge one', images: [{ ...item.images![0]!, n: 1, bytes: PREVIEW_MAX + 1 }] };
  const sessions = BASE.sessions.map((s: { id: string }) => (s.id === CLAYMORE ? { ...s, transcriptPath: transcript } : s));
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, sessions, threads: { ...BASE.threads, [CLAYMORE]: [...BASE.threads[CLAYMORE], item, big] } }));
  f = await launchFake(file);
});
test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('placeholders are chips with thumbnails; the preview steps with ← and →, and Esc closes it', async () => {
  const w = f.window;
  await openAgent(w, 'claymore-b8');
  const msg = w.locator('#msg-img-1');
  const c13 = msg.getByRole('button', { name: 'Image #13 from claymore-b8. Open the preview' });
  const c14 = msg.getByRole('button', { name: 'Image #14 from claymore-b8. Open the preview' });
  await expect(c13).toBeVisible();
  await expect(c14).toBeVisible();
  await expect(msg.locator('.txt')).not.toContainText('[Image #');
  await expect(msg.locator('.txt')).toContainText('The verbiage here is not formatted properly.');
  // Thumbnails are data: URLs from IPC, never file:// or remote
  await expect(c13.locator('img.ithumb')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(c14.locator('img.ithumb')).toBeVisible();

  await c13.click();
  await expect(w.getByRole('dialog', { name: 'Image #13 from claymore-b8' })).toBeVisible();
  const dlg = w.locator('dialog.imgview'); // its name follows the image shown
  const img = dlg.getByRole('img', { name: 'Image #13 from claymore-b8' });
  await expect(img).toHaveJSProperty('naturalWidth', 480);
  await expect(dlg.locator('.ivpos')).toHaveText('1 of 2');
  await expect(dlg.getByRole('button', { name: 'Close preview' })).toBeFocused();
  await expect(dlg.getByRole('button', { name: 'Copy image' })).toBeEnabled();
  await expect(dlg.getByRole('button', { name: 'Save as…' })).toBeEnabled();
  await expect(dlg.getByRole('button', { name: 'Open in Finder' })).toBeHidden();
  // Fit to the window
  const box = (await img.boundingBox())!, vp = w.viewportSize() ?? (await w.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  expect(box.width).toBeLessThanOrEqual(vp.width);
  expect(box.height).toBeLessThanOrEqual(vp.height);

  await w.keyboard.press('ArrowRight');
  await expect(w.getByRole('dialog', { name: 'Image #14 from claymore-b8' })).toBeVisible();
  await expect(w.getByRole('img', { name: 'Image #14 from claymore-b8' })).toHaveJSProperty('naturalWidth', 300);
  await expect(dlg.locator('.ivpos')).toHaveText('2 of 2');
  await w.keyboard.press('ArrowLeft');
  await expect(w.getByRole('img', { name: 'Image #13 from claymore-b8' })).toBeVisible();
  await w.keyboard.press('ArrowLeft'); // wraps round
  await expect(w.getByRole('img', { name: 'Image #14 from claymore-b8' })).toBeVisible();

  await w.keyboard.press('Escape');
  await expect(w.getByRole('dialog')).toHaveCount(0);
  await expect(c13).toBeFocused(); // back to the chip that opened it

  // The keyboard opens it too
  await c13.focus();
  await w.keyboard.press('Enter');
  await expect(w.getByRole('dialog', { name: 'Image #13 from claymore-b8' })).toBeVisible();
  await dlg.getByRole('button', { name: 'Copy image' }).click();
  await expect(dlg.getByRole('status')).toHaveText('Copied');
  await dlg.getByRole('button', { name: 'Close preview' }).click();
  await expect(w.getByRole('dialog')).toHaveCount(0);
});

test('an image over the cap says so, with Open in Finder for a session on this Mac', async () => {
  const w = f.window;
  await openAgent(w, 'claymore-b8');
  await w.locator('#msg-img-big').getByRole('button', { name: /Image #1 from claymore-b8/ }).click();
  const dlg = w.getByRole('dialog', { name: 'Image #1 from claymore-b8' });
  await expect(dlg.locator('.ivstage')).toHaveText('Image too large to preview');
  await expect(dlg.getByRole('button', { name: 'Open in Finder' })).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Copy image' })).toBeDisabled();
  await w.keyboard.press('Escape');
  await expect(w.getByRole('dialog')).toHaveCount(0);
});

test('the Snapshot and the thread hold image references, never their data', async () => {
  const w = f.window;
  await openAgent(w, 'claymore-b8');
  await expect(w.locator('#msg-img-1 img.ithumb').first()).toHaveAttribute('src', /^data:/);
  const [snap, thread] = await w.evaluate(async (id) => [JSON.stringify(await window.inbox.getSnapshot()), JSON.stringify(await window.inbox.getThread(id))], CLAYMORE);
  for (const b of B64) {
    expect(snap).not.toContain(b);
    expect(thread).not.toContain(b);
  }
  expect(thread).toContain('"images":[{"n":13');
});
