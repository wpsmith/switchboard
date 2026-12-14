// E2E: sounds with the mute button (spec §5.13). MOCK: FakeCore. No Testcontainers.
import { test, expect, type Page } from '@playwright/test';
import { homeFixture } from './home-fixture';
import fs from 'node:fs';
import { launchFake, fakeCalls, openAgent, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot } from './cafe-fixture';
import type { Session, Snapshot } from '../../src/shared/types';

function cafeFixture(): string {
  return homeFixture({ settings: { beta: { cafe: true, cafeSounds: true } } });
}

let f: FakeApp;
test.afterEach(async () => f?.close());

const frames = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null)?.cafeFrames ?? 0);
const cafeSounds = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSounds?: string[] }) | null)?.cafeSounds ?? []);
const cafeSoundsDecoded = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSoundsDecoded?: number }) | null)?.cafeSoundsDecoded ?? 0);

test('the mute button flips beta.cafeSounds, and Settings Beta switch follows', async () => {
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Find the sounds button
  const soundsBtn = w.locator('button.cafe-sounds');
  await expect(soundsBtn).toBeVisible();
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'true');

  // Click to mute - check that updateSettings was called
  await soundsBtn.click();
  await w.waitForTimeout(100);
  const calls = await fakeCalls(w);
  const updateCalls = calls.filter((c) => c.method === 'updateSettings');
  expect(updateCalls.length).toBeGreaterThan(0);
  const soundUpdate = updateCalls.at(-1)!.args[0] as { beta?: { cafeSounds?: boolean } };
  expect(soundUpdate.beta?.cafeSounds).toBe(false);

  // Open Settings → Beta and check the switch follows
  await w.keyboard.press('Meta+Comma');
  await w.getByRole('button', { name: 'Beta' }).click();
  const betaSoundsSwitch = w.getByRole('switch', { name: 'Sounds' });
  await expect(betaSoundsSwitch).not.toBeChecked();
});

test('with no beta.cafeSounds set, the Café opens muted (pill aria-pressed="false", no sound on walk-in), and Settings shows the switch off', async () => {
  const file = homeFixture({ settings: { beta: { cafe: true } } }); // no cafeSounds key
  f = await launchFake(file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // The Sounds pill is off
  const soundsBtn = w.locator('button.cafe-sounds');
  await expect(soundsBtn).toBeVisible();
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'false');

  // No sounds recorded on the initial draw
  expect(await cafeSounds(w)).toEqual([]);

  // A walk-in records no sound
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  const fresh: Session = { ...snap.sessions.find((s) => s.id === 'eval-12')!, id: 'new-muted', name: 'new-muted', cwd: '/tmp/new-muted' };
  await patchSnapshot(f.app, { sessions: [...snap.sessions, fresh] });
  await w.waitForTimeout(500);
  expect(await cafeSounds(w)).toEqual([]); // still no sounds

  // Settings shows the switch off
  await w.keyboard.press('Meta+Comma');
  await w.getByRole('button', { name: 'Beta' }).click();
  const betaSoundsSwitch = w.getByRole('switch', { name: 'Sounds' });
  await expect(betaSoundsSwitch).not.toBeChecked();
});

test('with sounds on, the first draw (places) records nothing, a walk-in records door, and joining the line records bell', async () => {
  const file = cafeSnapshot({ settings: { beta: { cafeSounds: true } } });
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  f = await launchFake(file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  const rigs = () => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs?: number }) | null)?.cafeRigs ?? 0);
  await expect.poll(rigs, { timeout: 20_000 }).toBe(11);
  expect(await cafeSounds(w)).toEqual([]); // the visit's first draw places everyone, silently

  // A new session walks in through the door
  const fresh: Session = { ...snap.sessions.find((s) => s.id === 'eval-12')!, id: 'new-1', name: 'new-1', cwd: '/Users/me/Projects/demo/new-1' };
  const sessions = [...snap.sessions, fresh];
  await patchSnapshot(f.app, { sessions });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door']);

  // Past the 2 s throttle, a working agent raises an ask and walks into the line
  await w.waitForTimeout(2100);
  const ml = snap.asks.find((a) => a.id === 'k-ml')!;
  await patchSnapshot(f.app, { sessions, asks: [...snap.asks, { ...ml, id: 'k-eval', sessionId: 'eval-12', since: Date.now() }] });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door', 'bell']);
});

test('sounds load and decode without page errors', async () => {
  const pageErrors: string[] = [];
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Listen for page errors
  w.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Click a cell to trigger an enter sound (force click through overlays)
  const canvas = w.locator('.cafe canvas');
  await canvas.click({ position: { x: 300, y: 300 }, force: true });
  await w.waitForTimeout(1000);

  // Wait for at least one sound to decode
  await expect.poll(() => cafeSoundsDecoded(w), { timeout: 5_000 }).toBeGreaterThan(0);

  // Check no "Unable to decode audio data" errors
  const decodeErrors = pageErrors.filter(msg => msg.includes('Unable to decode audio data'));
  expect(decodeErrors).toHaveLength(0);
});

test('the speaker icon shows waves when sounds on, X when sounds off (DA7)', async () => {
  f = await launchFake(cafeFixture());
  const w = f.window;

  // Open the Café
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  const soundsBtn = w.locator('button.cafe-sounds');
  await expect(soundsBtn).toBeVisible();

  // Sounds on: waves visible, X hidden
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'true');
  const wavesOnDisplay = await soundsBtn.locator('path.on').evaluate(el => getComputedStyle(el).display);
  const xOnDisplay = await soundsBtn.locator('path.off').evaluate(el => getComputedStyle(el).display);
  expect(wavesOnDisplay).not.toBe('none'); // waves should be visible
  expect(xOnDisplay).toBe('none'); // X should be hidden

  // Click to turn sounds off
  await soundsBtn.click();
  await w.waitForTimeout(100);
  await expect(soundsBtn).toHaveAttribute('aria-pressed', 'false');

  // Sounds off: X visible, waves hidden
  const wavesOffDisplay = await soundsBtn.locator('path.on').evaluate(el => getComputedStyle(el).display);
  const xOffDisplay = await soundsBtn.locator('path.off').evaluate(el => getComputedStyle(el).display);
  expect(wavesOffDisplay).toBe('none'); // waves should be hidden
  expect(xOffDisplay).not.toBe('none'); // X should be visible
});

// Café sounds only while the Café is the view on screen with nothing over it. `started` counts clips that really start
// (AudioBufferSourceNode.start); with `hold`, a sound file's fetch waits for release(), so its load resolves later.
type Spy = { started: number; hold: boolean; held: number; release(): void };
const spy = (w: Page) => w.evaluate(() => {
  const g = window as unknown as Spy;
  Object.assign(g, { started: 0, hold: false, held: 0 });
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...a: Parameters<typeof start>) {
    g.started++;
    return start.apply(this, a);
  };
  const fetch0 = window.fetch.bind(window);
  let waiting: (() => void)[] = [];
  g.release = () => { for (const r of waiting.splice(0)) r(); };
  window.fetch = async (input, init) => {
    if (g.hold && /\.(ogg|mp3|wav)\b/.test(String(input))) {
      g.held++;
      await new Promise<void>((r) => waiting.push(r));
    }
    return fetch0(input, init);
  };
});
const started = (w: Page) => w.evaluate(() => (window as unknown as Spy).started);
const held = (w: Page) => w.evaluate(() => (window as unknown as Spy).held);
const hold = (w: Page) => w.evaluate(() => void ((window as unknown as Spy).hold = true));
const release = (w: Page) => w.evaluate(() => (window as unknown as Spy).release());

async function openSounding(): Promise<{ w: Page; snap: Snapshot }> {
  const file = cafeSnapshot({ settings: { beta: { cafeSounds: true } } });
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  f = await launchFake(file);
  const w = f.window;
  await spy(w);
  await w.keyboard.press('Meta+4');
  const rigs = () => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs?: number }) | null)?.cafeRigs ?? 0);
  await expect.poll(rigs, { timeout: 20_000 }).toBe(11);
  return { w, snap };
}
const walkIn = (snap: Snapshot, ...ids: string[]): Session[] => [
  ...snap.sessions,
  ...ids.map((id) => ({ ...snap.sessions.find((s) => s.id === 'eval-12')!, id, name: id, cwd: `/Users/me/Projects/demo/${id}` }))
];
const askFrom = (snap: Snapshot, sessionId: string) => [...snap.asks, { ...snap.asks.find((a) => a.id === 'k-ml')!, id: `k-${sessionId}`, sessionId, since: Date.now() }];

test('no Café sound while Settings or the palette is over it, nor from a load that resolves under Settings; it still plays on screen', async () => {
  const { w, snap } = await openSounding();
  // A walk-in sounds the door, its file still loading
  await hold(w);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1') });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door']);
  await expect.poll(() => held(w)).toBe(1);
  // Settings opens over the Café (which stays mounted): the load resolving now plays nothing
  await w.keyboard.press('Meta+Comma');
  await expect(w.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await release(w);
  await w.waitForTimeout(1500);
  expect(await started(w)).toBe(0);
  // Past the 2 s throttle, under Settings: a walk-in and an ask (the bell) make no sound
  await w.waitForTimeout(600);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2'), asks: askFrom(snap, 'eval-12') });
  await w.waitForTimeout(1500);
  expect(await cafeSounds(w)).toEqual(['door']);
  // Settings closed, the command palette over the Café: still nothing
  await w.keyboard.press('Escape');
  await expect(w.getByRole('dialog', { name: 'Settings' })).toBeHidden();
  await w.keyboard.press('Meta+P');
  await expect(w.locator('.pal-wrap')).toBeVisible();
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2', 'new-3'), asks: askFrom(snap, 'eval-12') });
  await w.waitForTimeout(1500);
  expect(await cafeSounds(w)).toEqual(['door']);
  // Nothing over it: the Café sounds again, and the clip really starts
  await w.keyboard.press('Escape');
  await expect(w.locator('.pal-wrap')).toHaveCount(0);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2', 'new-3', 'new-4'), asks: askFrom(snap, 'eval-12') });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door', 'door']);
  await expect.poll(() => started(w), { timeout: 10_000 }).toBe(1);
});

test('no Café sound after leaving it for another Home mode or a thread: not from a load resolving later, nor from an enter or ask', async () => {
  const { w, snap } = await openSounding();
  const gone = () => expect(w.locator('.cafe canvas')).toHaveCount(0);
  // A walk-in sounds the door while its file loads; the user switches to Home, then the load resolves
  await hold(w);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1') });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door']);
  await expect.poll(() => held(w)).toBe(1);
  await w.keyboard.press('Meta+1');
  await gone();
  await release(w);
  await w.waitForTimeout(1500);
  expect(await started(w)).toBe(0);
  // In Home, an enter and an ask
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2'), asks: askFrom(snap, 'eval-12') });
  await w.waitForTimeout(1500);
  expect(await started(w)).toBe(0);
  // Back to the Café, a door while loading, then a thread opens from the sidebar; then an enter and an ask
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  expect(await cafeSounds(w)).toEqual([]);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2', 'new-3'), asks: askFrom(snap, 'eval-12') });
  await expect.poll(() => cafeSounds(w), { timeout: 10_000 }).toEqual(['door']);
  await expect.poll(() => held(w)).toBeGreaterThanOrEqual(2);
  await openAgent(w, 'api-7a');
  await gone();
  await release(w);
  await patchSnapshot(f.app, { sessions: walkIn(snap, 'new-1', 'new-2', 'new-3', 'new-4'), asks: askFrom(snap, 'api-7a') });
  await w.waitForTimeout(1500);
  expect(await started(w)).toBe(0);
});
