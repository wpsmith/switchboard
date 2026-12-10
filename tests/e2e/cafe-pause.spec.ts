// The on-demand loop, pausing when hidden and context loss (plan Task T3.6, spec 5.12, P1, P4).
// MOCK: FakeCore. Visibility is overridden in the page (R14): test windows never really hide. No Testcontainers: the
// Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot, chars } from './cafe-fixture';
import type { Snapshot } from '../../src/shared/types';
import type { CafeTheme } from '../../src/renderer/cafe/theme';

const THEME = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../src/renderer/cafe/themes/corner-cafe/theme.json'), 'utf8')) as CafeTheme;
const BREAK = 'The café is taking a break…';
const NO_WEBGL = "The café needs 3D graphics, which aren't available right now.";

type Hooked = HTMLCanvasElement & { cafeFrames: number; cafeTimers: number; cafeSettled: boolean };
const hook = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as Hooked | null;
  return c ? { frames: c.cafeFrames, timers: c.cafeTimers, settled: c.cafeSettled } : null;
});
const frames = async (w: Page) => (await hook(w))?.frames ?? -1;
const renderers = (w: Page) => w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0);
/** R14: document.visibilityState overridden in the page, and visibilitychange dispatched. */
const setHidden = (w: Page, hidden: boolean) => w.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
/** Counts requestAnimationFrame calls from now on, anyone's: read with rafCalls(). */
const countRaf = (w: Page) => w.evaluate(() => {
  const g = window as unknown as { rafCalls: number; rafReal?: typeof requestAnimationFrame };
  g.rafCalls = 0;
  g.rafReal ??= window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    g.rafCalls++;
    return g.rafReal!(cb);
  };
});
const rafCalls = (w: Page) => w.evaluate(() => (window as unknown as { rafCalls: number }).rafCalls);
const loseContext = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as HTMLCanvasElement;
  const gl = (c.getContext('webgl2') ?? c.getContext('webgl'))!;
  (window as unknown as { cafeLose: WEBGL_lose_context }).cafeLose = gl.getExtension('WEBGL_lose_context')!;
  (window as unknown as { cafeLose: WEBGL_lose_context }).cafeLose.loseContext();
});
const transformOf = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`).evaluate((b) => (b as HTMLElement).style.transform);

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** The TEN fixture's Café, every character built and the scene settled. */
async function open(): Promise<{ w: Page; file: string }> {
  const file = cafeSnapshot();
  f = await launchFake(file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(async () => (await w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs: number }) | null)?.cafeRigs)), { timeout: 20_000 }).toBe(11);
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
  return { w, file };
}

test('hidden: cafeFrames stops; visible again adds exactly one frame and plays no move', async () => {
  const { w, file } = await open();
  // talking to question-bot, whose text is typing
  await w.locator('.cafe-overlay .ch[data-id="question-bot"]').click();
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(1);
  await setHidden(w, true);
  // hidden: the typing is finished at once, whole (read at once: left alone it would finish in a second)
  expect(await w.evaluate(() => document.querySelectorAll('.cafe-dlg .caret').length)).toBe(0);
  await expect(w.locator('.cafe-dlg .body .q')).toHaveText('Which dataset should I use for training?');
  const before = await frames(w), at = await transformOf(w, 'question-bot');
  await countRaf(w);
  // a Snapshot that moves the line, while hidden: ml-pipeline's ask is answered, so question-bot steps up
  const { asks } = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  await patchSnapshot(f!.app, { asks: asks.map((a) => (a.id === 'k-ml' ? { ...a, state: 'answered', closedAt: Date.now() } : a)) });
  await expect.poll(async () => (await chars(w)).find((c) => c.id === 'question-bot')?.cell).toBe('5,12'); // the DOM is up to date
  await w.waitForTimeout(2000);
  expect(await hook(w)).toEqual({ frames: before, timers: 0, settled: true });
  expect(await rafCalls(w)).toBe(0); // nobody asked for a frame: not the scene, not the typing
  // visible again: every rig at its place, in exactly one frame, and nothing moving after it
  await setHidden(w, false);
  await expect.poll(() => frames(w)).toBe(before + 1);
  expect(await transformOf(w, 'question-bot')).not.toBe(at); // its button followed it in that frame
  await w.waitForTimeout(1000);
  expect(await hook(w)).toEqual({ frames: before + 1, timers: 0, settled: true });
});

test('a still scene requests no frame and has no Café timer pending', async () => {
  const { w } = await open();
  const before = await frames(w);
  await countRaf(w);
  await w.waitForTimeout(2000);
  expect(await hook(w)).toEqual({ frames: before, timers: 0, settled: true });
  expect(await rafCalls(w)).toBe(0);
});

test('a forced context loss shows the break notice, then the no-WebGL notice after 2 s; the quest log still answers', async () => {
  const { w } = await open();
  const notice = w.locator('.cafe-notice');
  await loseContext(w);
  await expect(notice).toHaveText(BREAK);
  await expect(notice).toBeVisible();
  expect((await hook(w))?.timers).toBe(1); // the 2 s wait, on later()
  await w.waitForTimeout(1500);
  await expect(notice).toHaveText(BREAK); // not yet
  await expect(notice).toHaveText(NO_WEBGL, { timeout: 1500 });
  await expect(w.locator('.cafe canvas')).toHaveCount(0);
  expect(await renderers(w)).toBe(0);
  // the quest log and the dialogue are DOM: answering still works
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.getByRole('complementary', { name: 'Quests' }).locator('[data-quest="k-question"]').click();
  await expect(w.locator('.cafe-dlg')).toHaveAttribute('aria-label', 'Talking with question-bot');
  await w.keyboard.press('Tab'); // skips the typing
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(0);
  await w.locator('.cafe-dlg').getByRole('button', { name: '2. Dataset B' }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-question', 1]]);
});

test('a context restored within 2 s hides the notice and renders one frame', async () => {
  const { w } = await open();
  const before = await frames(w);
  await loseContext(w);
  await expect(w.locator('.cafe-notice')).toHaveText(BREAK);
  await w.evaluate(() => (window as unknown as { cafeLose: WEBGL_lose_context }).cafeLose.restoreContext());
  await expect(w.locator('.cafe-notice')).toBeHidden();
  await expect.poll(() => frames(w)).toBe(before + 1);
  await w.waitForTimeout(2500); // past the 2 s: no no-WebGL notice, nothing pending
  await expect(w.locator('.cafe-notice')).toBeHidden();
  expect(await hook(w)).toEqual({ frames: before + 1, timers: 0, settled: true });
  expect(await renderers(w)).toBe(1);
});

test('leaving the view disposes: no canvas, and cafeTimers 0', async () => {
  const { w } = await open();
  const errors: string[] = [];
  w.on('pageerror', (e) => errors.push(e.message));
  await loseContext(w); // a Café timer is pending: the 2 s wait
  await expect(w.locator('.cafe-notice')).toHaveText(BREAK);
  await w.evaluate(() => ((window as unknown as { cafeOld: Element }).cafeOld = document.querySelector('.cafe canvas')!));
  expect(await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeTimers)).toBe(1);
  await w.keyboard.press('Meta+1');
  await expect(w.locator('canvas')).toHaveCount(0);
  expect(await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeTimers)).toBe(0);
  expect(await renderers(w)).toBe(0);
  const left = await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeFrames);
  // the scene's listeners went with it
  await setHidden(w, true);
  await setHidden(w, false);
  await w.evaluate(() => window.dispatchEvent(new Event('blur')));
  await w.waitForTimeout(2500);
  expect(errors).toEqual([]);
  expect(await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeFrames)).toBe(left);
  await expect(w.locator('.cafe-notice')).toHaveCount(0);
});

type SceneHook = {
  onFrame(fn: (dt: number) => boolean): () => void;
  setCamera(goal: { target: { x: number; z: number }; frame: { w: number; h: number } }, o: { animate: boolean; settle: number }): void;
};

test('a stepper keeps frames coming while it returns true, and the loop sleeps once it returns false', async () => {
  const { w } = await open();
  const before = await frames(w);
  // 30 calls: true 29 times, then false
  await w.evaluate(() => {
    let n = 0;
    (globalThis as unknown as { cafeScene: SceneHook }).cafeScene.onFrame(() => ++n < 30);
  });
  await expect.poll(() => frames(w)).toBe(before + 30);
  await w.waitForTimeout(500);
  expect(await hook(w)).toEqual({ frames: before + 30, timers: 0, settled: true });
  // one that always moves runs until it's removed
  await w.evaluate(() => {
    const g = globalThis as unknown as { cafeScene: SceneHook; cafeOff: () => void };
    g.cafeOff = g.cafeScene.onFrame(() => true);
  });
  await expect.poll(() => frames(w)).toBeGreaterThan(before + 40);
  expect((await hook(w))?.settled).toBe(false);
  await w.evaluate(() => (globalThis as unknown as { cafeOff: () => void }).cafeOff());
  await expect.poll(async () => (await hook(w))?.settled).toBe(true);
  const stopped = await frames(w);
  await w.waitForTimeout(500);
  expect(await frames(w)).toBe(stopped);
});

test('setCamera eases, moving every overlay, then stops asking for frames; animate: false is one frame', async () => {
  const { w } = await open();
  const c = THEME.camera;
  // Baseline at the whole frame first (T3.8's default view is the 78% follow frame), so this round-trip is a pure
  // position ease and the animate:false return lands exactly where it started.
  await w.evaluate(({ x, z, frame }) => {
    (globalThis as unknown as { cafeScene: SceneHook }).cafeScene.setCamera({ target: { x, z }, frame }, { animate: false, settle: 0.3 });
  }, { x: c.target.x, z: c.target.z, frame: c.frame });
  await expect.poll(async () => (await hook(w))?.settled).toBe(true);
  const before = await frames(w), at = await transformOf(w, 'old-3d');
  await w.evaluate(({ x, z, frame }) => {
    (globalThis as unknown as { cafeScene: SceneHook }).cafeScene.setCamera({ target: { x: x + 1, z }, frame }, { animate: true, settle: 0.3 });
  }, { x: c.target.x, z: c.target.z, frame: c.frame });
  await expect.poll(async () => (await hook(w))?.settled).toBe(true);
  const eased = (await frames(w)) - before;
  expect(eased).toBeGreaterThan(5); // it eased over several frames
  expect(eased).toBeLessThan(60); // and settled in about 0.3 s, well under a second
  const moved = await transformOf(w, 'old-3d');
  expect(moved).not.toBe(at); // every overlay followed the camera
  await w.waitForTimeout(1000);
  expect(await frames(w)).toBe(before + eased);
  // back, at once
  await w.evaluate(({ x, z, frame }) => {
    (globalThis as unknown as { cafeScene: SceneHook }).cafeScene.setCamera({ target: { x, z }, frame }, { animate: false, settle: 0.3 });
  }, { x: c.target.x, z: c.target.z, frame: c.frame });
  await expect.poll(() => frames(w)).toBe(before + eased + 1);
  await w.waitForTimeout(500);
  expect(await hook(w)).toEqual({ frames: before + eased + 1, timers: 0, settled: true });
  expect(await transformOf(w, 'old-3d')).toBe(at);
});

test('P4 timers cleared on hide/pause', async () => {
  const { w } = await open();
  // Arm a scene timer with scene.later()
  await w.evaluate(() => {
    (globalThis as unknown as { timerFired: boolean }).timerFired = false;
    (globalThis as unknown as { cafeScene: SceneHook & { later(fn: () => void, ms: number): void } }).cafeScene.later(() => {
      (globalThis as unknown as { timerFired: boolean }).timerFired = true;
    }, 5000);
  });
  expect((await hook(w))?.timers).toBe(1);
  // Hide the window
  await setHidden(w, true);
  // Timers should be cleared immediately
  expect(await hook(w)).toEqual({ frames: expect.any(Number), timers: 0, settled: true });
  // Wait to ensure the timer would have fired if it wasn't cleared
  await w.waitForTimeout(5500);
  const fired = await w.evaluate(() => (globalThis as unknown as { timerFired?: boolean }).timerFired ?? false);
  expect(fired).toBe(false);
});

test('listeners removed on dispose', async () => {
  const { w } = await open();
  const errors: string[] = [];
  w.on('pageerror', (e) => errors.push(e.message));
  // Spy on removeEventListener to count removals
  await w.evaluate(() => {
    const g = window as unknown as { cafeRemoveCount: number; cafeOld: Element };
    g.cafeRemoveCount = 0;
    const realRemove = document.removeEventListener.bind(document);
    document.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
      g.cafeRemoveCount++;
      return realRemove(type, listener, options);
    };
    const realRemoveWin = window.removeEventListener.bind(window);
    window.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
      g.cafeRemoveCount++;
      return realRemoveWin(type, listener, options);
    };
    g.cafeOld = document.querySelector('.cafe canvas')!;
    const realRemoveCanvas = g.cafeOld.removeEventListener.bind(g.cafeOld);
    g.cafeOld.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
      g.cafeRemoveCount++;
      return realRemoveCanvas(type, listener, options);
    };
  });
  const before = await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeFrames);
  // Leave the view (dispose) - should remove 4 listeners: visibilitychange, blur, webglcontextlost, webglcontextrestored
  await w.keyboard.press('Meta+1');
  await expect(w.locator('canvas')).toHaveCount(0);
  expect(await w.evaluate(() => (window as unknown as { cafeRemoveCount: number }).cafeRemoveCount)).toBeGreaterThanOrEqual(4);
  // cafeScene should be torn down
  expect(await w.evaluate(() => (globalThis as unknown as { cafeScene?: unknown }).cafeScene)).toBeUndefined();
  // Dispatch events that would trigger listeners if they weren't removed
  await setHidden(w, true);
  await setHidden(w, false);
  await w.evaluate(() => window.dispatchEvent(new Event('blur')));
  await w.waitForTimeout(500);
  // No new frames, no errors
  expect(await w.evaluate(() => (window as unknown as { cafeOld: Hooked }).cafeOld.cafeFrames)).toBe(before);
  expect(errors).toEqual([]);
});
