// Reduced motion end to end (spec A7): walks are 150 ms fades at the destination and clips snap, the line reorder after a
// sort flip fades, the dialogue's text shows whole, and the walk to a far agent (and back) and the camera all jump.
// MOCK: FakeCore. emulateMedia({ reducedMotion: 'reduce' }). No Testcontainers: the Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot } from './cafe-fixture';
import type { Snapshot } from '../../src/shared/types';

const REST_SEATS = ['3,7', '3,9', '3,10', '11,5', '12,5', '13,5', '15,5'];

type Hooked = HTMLCanvasElement & { cafeFrames: number; cafeRigs: number; cafeSettled: boolean; cafeMoves: { id: string; kind: string }[]; cafeJumps: number };
const hook = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as Hooked | null;
  return c ? { frames: c.cafeFrames, rigs: c.cafeRigs, settled: c.cafeSettled, moves: c.cafeMoves, jumps: c.cafeJumps } : null;
});
const frames = async (w: Page) => (await hook(w))?.frames ?? -1;
const played = async (w: Page) => (await hook(w))?.moves ?? [];
const settled = async (w: Page) => (await hook(w))?.settled ?? false;
const jumps = async (w: Page) => (await hook(w))?.jumps ?? -1;
const view = (w: Page) => w.evaluate(() => (globalThis as unknown as { cafeScene: { viewTarget(): { x: number; z: number } } }).cafeScene.viewTarget());
const at = async (w: Page, id: string) => {
  const b = w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
  return (await b.count()) ? `${await b.getAttribute('data-state')} ${await b.getAttribute('data-cell')}` : undefined;
};
const ch = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
const dlg = (w: Page) => w.locator('.cafe .cafe-dlg');
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Opens `file` in the Café with reduced motion emulated before entering, and waits for the agents and you to settle. */
async function open(file: string, rigs = 11): Promise<Page> {
  f = await launchFake(file);
  const w = f.window;
  await w.emulateMedia({ reducedMotion: 'reduce' });
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(async () => (await hook(w))?.rigs, { timeout: 20_000 }).toBe(rigs);
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  return w;
}

test('walks are 150 ms fades at the destination, and clips snap', async () => {
  const file = cafeSnapshot();
  const w = await open(file);
  expect(await at(w, 'ml-pipeline')).toBe('queued 5,12'); // first in line
  const before = await frames(w);
  // Answering ml's ask: normally a 1.2 s thank wave, then a walk across to a rest seat, while the line steps up.
  await patchSnapshot(f!.app, { asks: read(file).asks.map((a) => (a.id === 'k-ml' ? { ...a, state: 'answered', closedAt: Date.now() } : a)) });
  // the moves are issued (thank, then the two behind step up)
  await expect.poll(() => played(w)).toEqual([{ id: 'ml-pipeline', kind: 'thank' }, { id: 'question-bot', kind: 'walk' }, { id: 'docs-91', kind: 'walk' }]);
  // clips snap: the thank wave never plays, so no thanks mark ever shows
  expect(await ch(w, 'ml-pipeline').locator('.mk.thanks').count()).toBe(0);
  // it lands at its rest seat at once (a jump, not a ~2.5 s thank-then-walk)
  await expect.poll(() => at(w, 'ml-pipeline'), { timeout: 1500 }).toMatch(/^resting /);
  expect(REST_SEATS).toContain((await at(w, 'ml-pipeline'))!.split(' ')[1]);
  await expect.poll(() => at(w, 'question-bot'), { timeout: 1500 }).toBe('queued 5,12'); // stepped up to the head
  // a 150 ms fade ran at the destination (the stepped-up rigs fade in over several frames), then it settled
  await expect.poll(() => settled(w), { timeout: 1500 }).toBe(true);
  expect(await frames(w)).toBeGreaterThanOrEqual(before + 2);
});

test('the line reordering after a sort flip fades', async () => {
  // Fill the whole queue (8 cells, 5,12 down to 5,5) so a head↔tail reorder is a long move: an animated walk across the
  // line takes ~1.75 s, but a reduced fade lands at once. The five extra agents are newer than ml, so flipping to Newest
  // sends the oldest (ml) from the head to the tail.
  const file = cafeSnapshot();
  const snap = read(file) as Snapshot & { threads: Record<string, unknown> };
  const base = snap.sessions.find((s) => s.id === 'docs-91')!;
  const baseAsk = snap.asks.find((a) => a.id === 'k-docs')!;
  const MIN = 60_000;
  for (let i = 0; i < 5; i++) {
    const id = `q-extra-${i}`;
    snap.sessions.push({ ...base, id, name: id, pid: 52100 + i });
    snap.asks.push({ ...baseAsk, id: `k-${id}`, sessionId: id, itemId: null, since: Date.now() - (9 - i) * MIN }); // 9..5 min: newest
  }
  fs.writeFileSync(file, JSON.stringify(snap));
  const w = await open(file, 16); // 8 queued, 4 working, 2 resting, 1 outside, and you
  expect(await at(w, 'ml-pipeline')).toBe('queued 5,12'); // oldest is the head by default
  const beforeFrames = await frames(w), beforeJumps = await jumps(w);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.getByRole('complementary', { name: 'Quests' }).getByRole('button', { name: 'by Newest' }).click();
  // the reorder is issued as walks (not places or fades)
  await expect.poll(async () => (await played(w)).filter((m) => m.kind === 'walk').map((m) => m.id).sort()).toContain('ml-pipeline');
  expect((await played(w)).every((m) => m.kind === 'walk')).toBe(true);
  await expect.poll(() => settled(w), { timeout: 2000 }).toBe(true);
  // A7: reduced motion applied every one of those reorder walks AS A FADE (animate:false / jump), not an animated shuffle —
  // cafeJumps counts animatable moves played at once, and climbs by one per reordered agent. (This is the reduced-specific
  // bite: with motion on, each walk animates and cafeJumps does not move.)
  expect(await jumps(w)).toBeGreaterThan(beforeJumps);
  // and the reorder is correct: Newest-first now — the newest extra took the head, the oldest (ml) faded to the tail
  expect(await at(w, 'q-extra-4')).toBe('queued 5,12'); // newest (5 min) at the head
  expect(await at(w, 'ml-pipeline')).toBe('queued 5,5'); // oldest (45 min) at the tail
  expect(await frames(w)).toBeGreaterThan(beforeFrames); // the reorder drew
});

test('the dialogue’s text shows whole', async () => {
  const w = await open(cafeSnapshot());
  await ch(w, 'docs-91').focus();
  await w.keyboard.press('Enter'); // A4: walk up (a jump) and open the box
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91');
  // reduced: the text is whole the instant the box opens — no typing caret ever (an animated reveal would show one here)
  expect(await dlg(w).locator('.caret').count()).toBe(0);
  await expect(dlg(w).locator('.body .q')).toHaveText('Should I commit these changes now?');
});

test('the walk to a far agent and back are jumps; the camera jumps', async () => {
  const w = await open(cafeSnapshot());
  // the camera jumps: focusing a far agent out of the follow view pans to it in a single jumped frame, not an eased pan
  const before = await view(w), beforeFrames = await frames(w);
  await ch(w, 'pdf-render').focus(); // outside on the street, far from the player's seat
  await expect.poll(async () => { const v = await view(w); return Math.hypot(v.x - before.x, v.z - before.z); }, { timeout: 5000 }).toBeGreaterThan(0.5);
  await expect.poll(() => settled(w), { timeout: 5000 }).toBe(true);
  expect(await frames(w) - beforeFrames).toBeLessThan(5); // a jump (~1 frame), not an ~18-frame ease
  // the walk to it is a jump: Enter walks the player beside pdf-render at once, not an animated cross-room walk
  await w.keyboard.press('Enter');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with pdf-render');
  await expect(w.locator('.cafe-map')).not.toHaveAttribute('data-player-cell', '5,13', { timeout: 1500 }); // walked beside at once
  // Bye walks back home, also a jump
  await dlg(w).locator('button.bye').click();
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13', { timeout: 1500 });
});
