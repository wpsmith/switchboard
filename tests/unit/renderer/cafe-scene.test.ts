// The Café scene's set pieces that need no WebGL (plan Task T1.7, fix I1). No Testcontainers: files only.
import { expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Box3, type Mesh, type MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { drawSign, ease, glassPlane, put } from '../../../src/renderer/cafe/scene';
import type { CafeTheme, Shape } from '../../../src/renderer/cafe/theme';

const DIR = path.join(import.meta.dirname, '../../../src/renderer/cafe/themes/corner-cafe');
const theme = JSON.parse(fs.readFileSync(path.join(DIR, 'theme.json'), 'utf8')) as CafeTheme;
const k = 0.62 / 1.29; // the back wall's cut-down height (cafe-scene.js:279)

test("the kit's window glass is left as it comes, and the theme's tinted pane is added over the window wall", async () => {
  const buf = fs.readFileSync(path.join(DIR, 'assets/furniture/wallWindow.glb'));
  const g = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  const window = put(theme.scene.place.find((p) => p.model === 'wallWindow')!, g.scene.clone(true), theme.nav)!;
  const glass = theme.lighting.glass!;
  const pane = glassPlane(theme, glass)!;
  // the kit's own glass: pale green at alpha 0.5, as the GLB has it
  let kit: MeshStandardMaterial | undefined;
  window.traverse((o) => {
    const m = (o as Mesh).material as MeshStandardMaterial | undefined;
    if (m?.name === 'glass') kit = m;
  });
  expect(kit).toBeDefined();
  expect(kit!.opacity).toBe(0.5);
  expect(kit!.color.getHexString()).not.toBe('bfe3f2');
  // the design's pane: #bfe3f2 at 0.18 over tiles 1 to 3, 0.55k high at 0.66k, just inside the wall (cafe-scene.js:304-305)
  expect([glass.color, glass.opacity]).toEqual(['#bfe3f2', 0.18]);
  expect(pane.material.color.getHexString()).toBe('bfe3f2');
  expect(pane.material.opacity).toBe(0.18);
  expect([pane.material.transparent, pane.material.depthWrite]).toEqual([true, false]);
  expect(pane.geometry.parameters.width).toBe(3);
  expect(pane.geometry.parameters.height).toBeCloseTo(0.55 * k, 6);
  expect(pane.position.x).toBe(2.5);
  expect(pane.position.y).toBeCloseTo(0.66 * k, 6);
  expect(pane.position.z).toBeCloseTo(-0.03, 6);
  // the pane sits within the window wall placed by the kit's origin
  const box = new Box3().setFromObject(window);
  expect(box.min.x).toBeCloseTo(1, 6);
  expect(pane.position.y).toBeLessThan(box.max.y);
});

test('the camera ease (5.15) is critically damped: no overshoot, within 1% at `settle`, and asleep once there', () => {
  for (const settle of [0.3, 0.4]) {
    const s = { x: 0, v: 0 };
    let t = 0, peak = 0, at = -1;
    while (t < 2) {
      const moving = ease(s, 1, settle, 1 / 60);
      t += 1 / 60;
      peak = Math.max(peak, s.x);
      if (at < 0 && Math.abs(1 - s.x) < 0.01) at = t;
      if (!moving) break;
    }
    expect(peak).toBeLessThanOrEqual(1);
    expect(at).toBeGreaterThan(settle * 0.6);
    expect(at).toBeLessThan(settle * 1.1);
    expect(s).toEqual({ x: 1, v: 0 }); // snapped to the goal, so the loop can sleep
    expect(t).toBeLessThan(settle * 2);
  }
  // a long frame (dt capped at 0.1 s) stays stable
  const s = { x: 0, v: 0 };
  ease(s, 1, 0.3, 0.1);
  expect(s.x).toBeGreaterThan(0);
  expect(s.x).toBeLessThan(1);
});

/** A 2D context that records what's drawn: each fillText as [text, x, y, font, align, fill]. */
function recorder() {
  const texts: [string, number, number, string, string, unknown][] = [], rects: unknown[] = [];
  const x = {
    fillStyle: '' as unknown, font: '', textAlign: 'start' as CanvasTextAlign,
    createLinearGradient: () => ({ stops: [] as [number, string][], addColorStop(o: number, c: string) { this.stops.push([o, c]); } }),
    fillRect: () => void rects.push(x.fillStyle),
    fillText: (t: string, px: number, py: number) => void texts.push([t, px, py, x.font, x.textAlign, x.fillStyle])
  };
  return { x: x as unknown as Parameters<typeof drawSign>[0], texts, rects };
}
type Sign = Extract<Shape, { kind: 'sign' }>;
const signs = (theme.scene.shapes ?? []).filter((s): s is Sign => s.kind === 'sign');

test("the sign draws copy.place as its title, in the design's italic Georgia, with its subtitle under it (B2)", () => {
  const sign = signs.find((s) => s.style === 'sign')!, w = Math.round(sign.size.w * 256), h = Math.round(sign.size.h * 256);
  const r = recorder();
  drawSign(r.x, sign, theme.copy, w, h);
  expect(r.texts.map((t) => t[0])).toEqual(['Corner Café', 'C O F F E E  ·  C A K E  ·  G O O D   C O M P A N Y']);
  expect(r.texts[0].slice(1)).toEqual([w / 2, h * 0.62, `italic ${h * 0.56}px Georgia, serif`, 'center', '#F6E3BF']);
  expect((r.rects[0] as { stops: unknown }).stops).toEqual([[0, '#7A4A2E'], [1, '#5E3720']]);
  // the text is the theme's copy, not baked in: another place name is drawn instead
  const other = recorder();
  drawSign(other.x, sign, { ...theme.copy, place: 'The Night Owl' }, w, h);
  expect(other.texts[0][0]).toBe('The Night Owl');
});

test('the chalkboard draws its heading, each row with its price set right, and its footer (B3)', () => {
  const board = signs.find((s) => s.style === 'chalkboard')!, w = 159, h = 159;
  const r = recorder();
  drawSign(r.x, board, theme.copy, w, h);
  expect(r.texts.map((t) => [t[0], t[4]])).toEqual([
    ['Today', 'center'],
    ['Flat white lie', 'left'], ['3.50', 'right'], ['Conflict muffin', 'left'], ['2.75', 'right'],
    ['Rubber-duck latte', 'left'], ['4.25', 'right'], ['Decaf (but why?)', 'left'], ['3.00', 'right'],
    ['ask about our refactor scones', 'center']
  ]);
  expect(r.rects).toEqual(['#6B4129', '#2D3532']); // the frame, then the board inside it
  expect(r.texts[3][2]).toBeCloseTo(h * 0.49, 6); // the second row, 0.13 h under the first
  expect(r.texts.at(-1)![3]).toMatch(/^italic /);
});
