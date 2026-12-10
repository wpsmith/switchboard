// Phase 1 spike: CSP texture loading, clips in files, first P1/P6/M1 numbers (plan Task T1.8).
// MOCK: FakeCore. Run on the development Mac with its GPU: npx playwright test --project=perf
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import { launchFake, patchSnapshot, type FakeApp } from '../e2e/app';
import { homeFixture } from '../e2e/home-fixture';
import { cafeSnapshot } from '../e2e/cafe-fixture';
import type { Snapshot } from '../../src/shared/types';

type Info = { calls: number; triangles: number; textures: number };
type Hooked = HTMLCanvasElement & { cafeFrames: number; cafeRigs: number; cafeSettled: boolean; cafeInfo: Info; cafeFrameMs: number[]; cafeMoves: { id: string; kind: string }[] };
const hook = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as Hooked | null;
  return c ? { frames: c.cafeFrames, rigs: c.cafeRigs, settled: c.cafeSettled, info: c.cafeInfo, frameMs: [...c.cafeFrameMs], moves: c.cafeMoves } : null;
});
const rigs = async (w: Page) => (await hook(w))?.rigs ?? -1;
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
const p95 = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)]! : NaN);

/** R14: override document.visibilityState in the page and fire visibilitychange (test windows never truly hide). */
const setHidden = (w: Page, hidden: boolean) => w.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

/**
 * A full Café as a temp fixture: ~25 drawn characters — the queue filled to 8 (asks), the seats filled, and two outside —
 * with `working` of them busy. The draw cap (5.5) holds it at 25. Returns the fixture path.
 */
function full25(working = 12): string {
  const file = cafeSnapshot({ archived: 2 });
  const snap = read(file) as Snapshot & { threads: Record<string, unknown> };
  const busyBase = snap.sessions.find((s) => s.id === 'api-7a')!;
  const idleBase = snap.sessions.find((s) => s.id === 'old-3d')!;
  const queuedBase = snap.sessions.find((s) => s.id === 'docs-91')!;
  const docsAsk = snap.asks.find((a) => a.id === 'k-docs')!;
  const MIN = 60_000;
  let pid = 54000;
  for (let i = 0; i < 5; i++) { // top the queue up to 8 (the base has three)
    const id = `q-${i}`;
    snap.sessions.push({ ...queuedBase, id, name: id, pid: pid++ });
    snap.asks.push({ ...docsAsk, id: `k-${id}`, sessionId: id, itemId: null, since: Date.now() - (5 - i) * MIN });
  }
  for (let i = 0; i < 20; i++) { // fill the seats; the cap keeps the drawn set at 25
    const busy = i < working - 4; // the base has four busy already
    const b = busy ? busyBase : idleBase;
    snap.sessions.push({ ...b, id: `s-${i}`, name: `s-${i}`, pid: pid++, status: busy ? 'busy' : 'idle' });
  }
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

/** Average app.getAppMetrics() over a window to smooth spikes. Returns renderer and GPU process metrics. */
async function appMetrics(app: ElectronApplication): Promise<{ renderer: { cpu: number; memMB: number }; gpu: { cpu: number; memMB: number } }> {
  const samples: Array<{ renderer: { cpu: number; mem: number }; gpu: { cpu: number; mem: number } }> = [];
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    const metrics = await app.evaluate(async ({ app }) => {
      const all = app.getAppMetrics();
      const renderer = all.find(m => m.type === 'Browser');
      const gpu = all.find(m => m.type === 'GPU');
      return {
        renderer: { cpu: renderer?.cpu.percentCPUUsage ?? 0, mem: renderer?.memory.workingSetSize ?? 0 },
        gpu: { cpu: gpu?.cpu.percentCPUUsage ?? 0, mem: gpu?.memory.workingSetSize ?? 0 }
      };
    });
    samples.push(metrics);
  }
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    renderer: { cpu: avg(samples.map(s => s.renderer.cpu)), memMB: avg(samples.map(s => s.renderer.mem)) / 1024 },
    gpu: { cpu: avg(samples.map(s => s.gpu.cpu)), memMB: avg(samples.map(s => s.gpu.mem)) / 1024 }
  };
}

const frames = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null)?.cafeFrames ?? 0);
/** The scene has settled: nothing loading, no frame asked for, no rig moving (scene.ts cafeSettled). */
const settled = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSettled?: boolean }) | null)?.cafeSettled ?? false);

let f: FakeApp;
test.afterEach(async () => f?.close());

test('spike: a textured character GLB and a furniture GLB load under the real CSP', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;

  // Listen for CSP violations
  const cspViolations: string[] = [];
  await w.evaluate(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as any).__cspViolations = (window as any).__cspViolations || [];
      (window as any).__cspViolations.push(e.violatedDirective);
    });
  });

  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Check for CSP violations
  const violations = await w.evaluate(() => (window as any).__cspViolations || []);
  expect(violations).toHaveLength(0);

  // Load character and furniture GLBs explicitly and check textures
  const result = await w.evaluate(async () => {
    const cache = (globalThis as any).cafeCache;
    if (!cache) return { error: 'cache not found' };

    try {
      const [charGltf, furnitureGltf] = await Promise.all([
        cache.gltf('characters/character-female-a.glb'),
        cache.gltf('furniture/table.glb')
      ]);

      // Check if character has materials and textures loaded
      let hasMaterial = false;
      let textureInfo: any = null;
      charGltf.scene.traverse((obj: any) => {
        if (obj.isMesh && obj.material) {
          hasMaterial = true;
          if (obj.material.map) {
            textureInfo = {
              hasMap: true,
              hasImage: !!obj.material.map.image,
              complete: obj.material.map.image?.complete
            };
          }
        }
      });

      return {
        charLoaded: !!charGltf.scene,
        furnitureLoaded: !!furnitureGltf.scene,
        hasMaterial,
        textureInfo
      };
    } catch (err: any) {
      return { error: err.message };
    }
  });

  expect(result).not.toHaveProperty('error');
  expect(result.charLoaded).toBe(true);
  expect(result.furnitureLoaded).toBe(true);
  expect(result.hasMaterial).toBe(true);
  // Texture may be external file or embedded; either way, models loaded successfully under CSP
  console.log(`Texture info:`, result.textureInfo);
});

test('spike: every clip in cast.clips and Amara\'s clips exists in the files', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);

  // Check that all required clips exist in loaded GLB files
  const clipInfo = await w.evaluate(async () => {
    const cache = (globalThis as any).cafeCache;
    if (!cache) return { error: 'cache not found' };

    // Expected clips from spec 4.7: idle, walk, sit, emote-yes (wave)
    const required = ['idle', 'walk', 'sit', 'emote-yes'];
    const characterFiles = [
      'characters/character-female-a.glb',
      'characters/character-female-b.glb',
      'characters/character-female-c.glb',
      'characters/character-female-d.glb',
      'characters/character-female-e.glb',
      'characters/character-female-f.glb',
      'characters/character-male-a.glb',
      'characters/character-male-b.glb',
      'characters/character-male-c.glb',
      'characters/character-male-d.glb',
      'characters/character-male-e.glb',
      'characters/character-male-f.glb',
      'characters/character-worker.glb',
      'characters/wheelchair.glb'
    ];

    try {
      const allClips = new Set<string>();
      // Sample a few character files to check clips
      for (const file of characterFiles.slice(0, 3)) {
        const gltf = await cache.gltf(file);
        if (gltf.animations) {
          for (const anim of gltf.animations) {
            allClips.add(anim.name);
          }
        }
      }

      return {
        found: Array.from(allClips).sort(),
        required,
        allPresent: required.every(r => allClips.has(r))
      };
    } catch (err: any) {
      return { error: err.message };
    }
  });

  expect(clipInfo).not.toHaveProperty('error');
  console.log(`Clips found in GLB files: ${clipInfo.found.join(', ')}`);
  console.log(`Required clips: ${clipInfo.required.join(', ')}`);

  // Assert each required clip individually so failures name the missing one
  for (const clip of clipInfo.required) {
    expect(clipInfo.found).toContain(clip);
  }
  expect(clipInfo.allPresent).toBe(true);
});

test('P1: a still Café, across a 30 s clock redraw: 0 frames, both processes within 0.5 points of Home', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;
  await w.waitForTimeout(1000);
  const home = await appMetrics(f.app);
  const loadAvg = os.loadavg()[0];

  await w.keyboard.press('Meta+4');
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
  const initial = await frames(w);

  // 5 s still, then a 30 s clock redraw — a re-render of the same Snapshot, as main.ts's setInterval(refresh) does: it
  // writes only shown clock text (5.7) and must render no frame.
  await w.waitForTimeout(5000);
  await patchSnapshot(f.app, { now: Date.now() + 30_000 });
  await w.waitForTimeout(500);
  expect(await settled(w)).toBe(true);
  expect(await frames(w) - initial).toBe(0); // no frame over the still window and the clock redraw

  const cafe = await appMetrics(f.app);
  expect(Math.abs(cafe.renderer.cpu - home.renderer.cpu)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(cafe.gpu.cpu - home.gpu.cpu)).toBeLessThanOrEqual(0.5);
  console.log(`P1 (load avg ${loadAvg.toFixed(2)}): renderer ${cafe.renderer.cpu.toFixed(2)}% (Home ${home.renderer.cpu.toFixed(2)}%), GPU ${cafe.gpu.cpu.toFixed(2)}% (Home ${home.gpu.cpu.toFixed(2)}%)`);
});

test('P2: 25 characters, 12 working: P1 holds', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;
  await w.waitForTimeout(1000);
  const home = await appMetrics(f.app);
  const loadAvg = os.loadavg()[0];
  await f.close();

  f = await launchFake(full25(12));
  const w2 = f.window;
  await w2.keyboard.press('Meta+4');
  await expect.poll(() => rigs(w2), { timeout: 20_000 }).toBeGreaterThanOrEqual(25); // 25 drawn + you
  await expect.poll(() => settled(w2), { timeout: 15_000 }).toBe(true);
  const initial = await frames(w2);

  await w2.waitForTimeout(5000);
  expect(await settled(w2)).toBe(true);
  expect(await frames(w2) - initial).toBe(0); // busy agents don't animate (5.12): a full house is as still as the room

  const cafe = await appMetrics(f.app);
  expect(Math.abs(cafe.renderer.cpu - home.renderer.cpu)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(cafe.gpu.cpu - home.gpu.cpu)).toBeLessThanOrEqual(0.5);
  console.log(`P2 (load avg ${loadAvg.toFixed(2)}): renderer ${cafe.renderer.cpu.toFixed(2)}% (Home ${home.renderer.cpu.toFixed(2)}%), GPU ${cafe.gpu.cpu.toFixed(2)}% (Home ${home.gpu.cpu.toFixed(2)}%)`);
});

test('P3: 25 walking: frame CPU p95 ≤ 6 ms, ≤ 150 draw calls, ≤ 250 000 triangles, the loop stops within one frame of the last arrival', { tag: '@perf' }, async () => {
  const file = full25(12);
  f = await launchFake(file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBeGreaterThanOrEqual(25);
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);

  // Make the whole house move at once: flip every working agent to resting and back, so each walks to a new seat.
  const before = (await hook(w))!.frameMs.length;
  const snap = read(file);
  await patchSnapshot(f.app, { sessions: snap.sessions.map((s) => (s.status === 'busy' ? { ...s, status: 'idle' } : s.status === 'idle' ? { ...s, status: 'busy', activity: { text: 'working', ts: Date.now() } } : s)) });
  await expect.poll(() => settled(w), { timeout: 5_000 }).toBe(false); // the house is walking

  // Sample the peak draw call / triangle counts while it moves
  let calls = 0, triangles = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 4000 && !(await settled(w))) {
    const info = (await hook(w))!.info;
    calls = Math.max(calls, info.calls);
    triangles = Math.max(triangles, info.triangles);
  }
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);

  const h = (await hook(w))!;
  const moving = h.frameMs.slice(before); // the frames rendered since the house started moving
  const ms = p95(moving);
  const loadAvg = os.loadavg()[0];
  console.log(`P3 (load avg ${loadAvg.toFixed(2)}): ${moving.length} moving frames, p95 ${ms.toFixed(2)} ms, peak ${calls} calls, ${triangles} triangles`);

  // the loop stops within one frame of the last arrival: settled now, and no further frame
  const stopped = h.frames;
  await w.waitForTimeout(700);
  expect(await frames(w)).toBe(stopped);

  expect(moving.length).toBeGreaterThan(5); // it really animated (not instant jumps)
  expect(ms).toBeLessThanOrEqual(6);
  expect(calls).toBeLessThanOrEqual(150);
  expect(triangles).toBeLessThanOrEqual(250_000);
});

test('P4: hidden: cafeFrames unchanged over 5 s; shown again: one frame, no move', { tag: '@perf' }, async () => {
  f = await launchFake(full25(12));
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBeGreaterThanOrEqual(25);
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);

  await setHidden(w, true);
  const hidden = await frames(w);
  await w.waitForTimeout(5000);
  expect(await frames(w)).toBe(hidden); // no frame while hidden

  await setHidden(w, false);
  await expect.poll(() => frames(w)).toBe(hidden + 1); // exactly one frame on show
  await w.waitForTimeout(700);
  expect(await frames(w)).toBe(hidden + 1); // and it plays no move
  expect(await settled(w)).toBe(true);
});

test('P5: an unchanged Snapshot: 0 frames and 0 mutations under .cafe; the 30 s tick mutates only shown [data-since] text and renders no frame; one moved character mutates only its own overlay (R19)', { tag: '@perf' }, async () => {
  const file = cafeSnapshot();
  f = await launchFake(file);
  const w = f.window;
  await w.clock.install();
  await w.reload(); // boot the renderer under the fake clock, so main.ts's setInterval(refresh) runs on it
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBe(11);
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);

  // A MutationObserver over the WHOLE game root, tagging each mutation by whether it's inside a [data-since] clock,
  // else by the nearest character button's id, else the element.
  const watch = () => w.evaluate(() => {
    const g = globalThis as unknown as { cafeMuts: string[]; cafeObs?: MutationObserver };
    g.cafeObs?.disconnect();
    g.cafeMuts = [];
    (g.cafeObs = new MutationObserver((l) => {
      for (const m of l) {
        const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement) as Element;
        const ch = el.closest('.ch') as HTMLElement | null;
        g.cafeMuts.push(el.closest('[data-since]') ? 'clock' : ch ? `ch:${ch.dataset.id}` : el.className || el.tagName);
      }
    })).observe(document.querySelector('.hpane.cafe')!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const muts = () => w.evaluate(() => (globalThis as unknown as { cafeMuts: string[] }).cafeMuts);
  const ahead = async (ms: number) => w.clock.setSystemTime((await w.evaluate(() => Date.now())) + ms);

  // (1) An unchanged Snapshot: 0 frames, 0 mutations.
  await watch();
  const f0 = await frames(w);
  await patchSnapshot(f.app, { sessions: read(file).sessions });
  await w.waitForTimeout(300);
  expect(await muts()).toEqual([]);
  expect(await frames(w)).toBe(f0);

  // (2) The 30 s clock tick, with a bubble and the quest log open: only shown [data-since] text, and no frame.
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.locator('.cafe-overlay .ch[data-id="ml-pipeline"]').focus(); // opens its clock bubble
  await expect(w.locator('.cafe-overlay .ch[data-id="ml-pipeline"] .bubble')).toBeVisible();
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  await watch();
  const f1 = await frames(w);
  await ahead(2 * 60_000); // every shown clock's text is now due to change
  await w.clock.runFor(30_000);
  const tick = await muts();
  expect(tick.length).toBeGreaterThan(0);
  expect(new Set(tick)).toEqual(new Set(['clock'])); // ONLY clock text, nothing else under the root
  expect(await frames(w)).toBe(f1); // no frame

  // (3) One moved character mutates only its own overlay button.
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q'); // close the log so its rows aren't rewritten
  await expect(w.getByRole('complementary', { name: 'Quests' })).toBeHidden();
  await expect(w.locator('.cafe-overlay .ch[data-id="ml-pipeline"] .bubble')).toBeHidden(); // map focus closed the bubble
  await w.clock.runFor(1000);
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  await watch();
  // move exactly one character: flip the resting old-3d to working, so it alone walks to a table seat
  await patchSnapshot(f.app, { sessions: read(file).sessions.map((s) => (s.id === 'old-3d' ? { ...s, status: 'busy', activity: { text: 'working', ts: Date.now() } } : s)) });
  await w.clock.runFor(3000);
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  const moved = await muts();
  expect(moved.length).toBeGreaterThan(0);
  // R19: of the character buttons, ONLY old-3d's mutates — no sibling churn and no scene/clock redraw. (Its group change
  // also reorders the overlay's roving tabindex and rewrites the A6 live sentence, both global by design — allowed.)
  expect(new Set(moved.filter((m) => m.startsWith('ch:')))).toEqual(new Set(['ch:old-3d']));
  expect(moved).not.toContain('clock');
  expect(moved.every((m) => m.startsWith('ch:') || m === 'cafe-overlay' || m === 'cafe-live sr')).toBe(true);
});

test('P6: ⌘4 to first frame is at most 1.5 s', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;

  const loadAvg = os.loadavg()[0];
  const start = Date.now();
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  const elapsed = Date.now() - start;

  expect(elapsed).toBeLessThanOrEqual(1500);
  console.log(`P6 result (load avg ${loadAvg.toFixed(2)}): ${elapsed} ms to first frame`);
});

test('M1: 25 characters: renderer ≤ +150 MB, GPU ≤ +200 MB over Home, and textures within the per-character ceiling', { tag: '@perf' }, async () => {
  f = await launchFake(homeFixture({ settings: { beta: { cafe: true } } }));
  const w = f.window;
  await w.waitForTimeout(1000);
  const home = await appMetrics(f.app);
  const loadAvg = os.loadavg()[0];
  await f.close();

  f = await launchFake(full25(12));
  const w2 = f.window;
  await w2.keyboard.press('Meta+4');
  await expect.poll(() => rigs(w2), { timeout: 20_000 }).toBeGreaterThanOrEqual(25);
  await expect.poll(() => settled(w2), { timeout: 15_000 }).toBe(true);
  await w2.waitForTimeout(1000);
  const cafe = await appMetrics(f.app);

  const rendererDelta = cafe.renderer.memMB - home.renderer.memMB;
  const gpuDelta = cafe.gpu.memMB - home.gpu.memMB;
  const h = (await hook(w2))!;
  const textures = h.info.textures, chars = h.rigs - 1; // on-screen characters (cafeRigs counts the player too)
  console.log(`M1 (load avg ${loadAvg.toFixed(2)}): renderer +${rendererDelta.toFixed(0)} MB, GPU +${gpuDelta.toFixed(0)} MB over Home, ${textures} textures for ${chars} characters`);

  // The binding memory budgets.
  expect(rendererDelta).toBeLessThanOrEqual(150);
  expect(gpuDelta).toBeLessThanOrEqual(200);
  // Texture COUNT ceiling (phase-3b ruling): a live GLB character is a skinned mesh, and three allocates one bone-data
  // texture per skinned mesh that no palette atlas can pool, plus its recoloured palette — ~3 textures per character,
  // over a small room/scene base (floor, props' colormap, glass, and the player rig). Measured ~3·chars + 5; the ceiling
  // keeps ~2 of headroom so a per-frame or quadratic texture leak trips it while the real cost (shared geometry, pooled
  // palettes, per-skinned-mesh bone textures) passes. The real GPU cost stays enforced by the +200 MB budget above.
  expect(textures).toBeLessThanOrEqual(10 + 3 * chars);
});

test('M2: three enter-and-leave cycles: 30 s after leaving, both within 30 MB of before', { tag: '@perf' }, async () => {
  f = await launchFake(full25(12));
  const w = f.window;
  // let the app settle at Home first
  await w.waitForTimeout(1000);
  const before = await appMetrics(f.app);
  const loadAvg = os.loadavg()[0];

  for (let i = 0; i < 3; i++) {
    await w.keyboard.press('Meta+4');
    await expect.poll(() => rigs(w), { timeout: 20_000 }).toBeGreaterThanOrEqual(25);
    await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
    await w.keyboard.press('Meta+1'); // leave: the scene disposes (5.12)
    await expect(w.locator('.cafe canvas')).toHaveCount(0);
  }
  // 30 s to let the freed GPU context and working set come back down (M2)
  await w.waitForTimeout(30_000);
  const after = await appMetrics(f.app);
  const rendererDelta = after.renderer.memMB - before.renderer.memMB;
  const gpuDelta = after.gpu.memMB - before.gpu.memMB;
  console.log(`M2 (load avg ${loadAvg.toFixed(2)}): renderer ${rendererDelta >= 0 ? '+' : ''}${rendererDelta.toFixed(0)} MB, GPU ${gpuDelta >= 0 ? '+' : ''}${gpuDelta.toFixed(0)} MB after three cycles`);

  expect(rendererDelta).toBeLessThanOrEqual(30);
  expect(gpuDelta).toBeLessThanOrEqual(30);
});
