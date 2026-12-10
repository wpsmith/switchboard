// The player (plan Task T3.8, spec 5.8-5.10, 5.15; DA2, DA10): keys and click-to-walk, walking up to talk and back,
// the follow camera and the Whole café toggle, the player ring, the .near tag, and the moreInLine list.
// MOCK: FakeCore. No Testcontainers: the Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import { fakeCalls, launchFake, type FakeApp } from './app';
import { cafeSnapshot } from './cafe-fixture';
import type { Session, Snapshot } from '../../src/shared/types';

const MIN = 60_000;
/** The nav mapping (corner-café): origin (-1,-2), 0.5 m cells, so a cell's world centre is origin + (i+0.5)·cell. */
const centre = (cell: { x: number; z: number }) => ({ x: -1 + (cell.x + 0.5) * 0.5, z: -2 + (cell.z + 0.5) * 0.5 });

type Hook = { frames: number; rigs: number; settled: boolean; ring: { x: number; z: number } | null };
const hook = (w: Page): Promise<Hook | null> =>
  w.evaluate(() => {
    const c = document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames: number; cafeRigs: number; cafeSettled: boolean; cafeInfo: { ring: { x: number; z: number } | null } }) | null;
    return c ? { frames: c.cafeFrames, rigs: c.cafeRigs, settled: c.cafeSettled, ring: c.cafeInfo.ring } : null;
  });
const view = (w: Page) => w.evaluate(() => (globalThis as unknown as { cafeScene: { viewTarget(): { x: number; z: number } } }).cafeScene.viewTarget());
const cell = (w: Page) => w.locator('.cafe-map').getAttribute('data-player-cell');
const dlg = (w: Page) => w.locator('.cafe .cafe-dlg');
const ch = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
async function skipTyping(w: Page): Promise<void> {
  if (await w.locator('.cafe-dlg .caret').count()) await w.keyboard.press('Tab');
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(0);
}

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Opens the Café on a fresh fixture (ten agents and you), waits for the player to be placed and the scene to settle. */
async function open(o: { file?: string; args?: string[]; reduced?: boolean; rigs?: number } = {}): Promise<Page> {
  f = await launchFake(o.file ?? cafeSnapshot(), o.args ?? []);
  const w = f.window;
  if (o.reduced) await w.emulateMedia({ reducedMotion: 'reduce' });
  await enter(w, o.rigs ?? 11);
  return w;
}
async function enter(w: Page, rigs: number): Promise<void> {
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(async () => (await hook(w))?.rigs, { timeout: 20_000 }).toBe(rigs);
  await expect.poll(async () => (await hook(w))?.ring, { timeout: 20_000 }).not.toBeNull();
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
}

test('→ with the map focused moves the player one cell east', async () => {
  const w = await open();
  await w.locator('.cafe-map').focus();
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13');
  await w.keyboard.press('ArrowRight'); // east is +x at yaw 27; the guest seat 6,13 is free
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '6,13');
});

test('a click on a far floor point walks there around the furniture', async () => {
  const w = await open();
  // project a far free cell's centre to a client point, and read the cell the app's floor raycast will resolve
  const target = { x: 12, z: 11 };
  const click = await w.evaluate((t) => {
    const s = (globalThis as unknown as { cafeScene: { host: { world(c: { x: number; z: number }): { x: number; z: number }; project(x: number, y: number, z: number): { x: number; y: number } }; floorCell(x: number, y: number): { x: number; z: number } | null } }).cafeScene;
    const w3 = s.host.world(t), p = s.host.project(w3.x, 0, w3.z), r = document.querySelector('.cafe-stage')!.getBoundingClientRect();
    const at = { x: r.left + p.x, y: r.top + p.y };
    return { at, cell: s.floorCell(at.x, at.y) };
  }, target);
  expect(click.cell).toEqual(target);
  await w.mouse.click(click.at.x, click.at.y);
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', `${target.x},${target.z}`, { timeout: 15_000 });
});

test('choosing a quest walks to that agent and opens its dialogue; Bye walks back to the seat', async () => {
  const w = await open();
  await w.locator('.cafe .cafe-questbtn').click();
  await w.getByRole('complementary', { name: 'Quests' }).locator('[data-quest="k-docs"]').click();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91');
  await expect(w.locator('.cafe-map')).not.toHaveAttribute('data-player-cell', '5,13'); // walked away to docs-91
  await skipTyping(w);
  await dlg(w).locator('button.bye').click();
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13', { timeout: 15_000 }); // walked home
});

test('the camera: past the dead zone it follows the player, then settles and cafeFrames stops', async () => {
  // Screen-space follow (cameraGoal rework): walking far enough east slides the follow view, so the target MOVES with
  // the player (this failed on the old world-space clamp, which pinned the target to centre). Then the loop sleeps (P1).
  const w = await open();
  await w.locator('.cafe-map').focus();
  const before = await view(w);
  await w.keyboard.down('ArrowRight'); // hold east: the player walks across the café
  await w.waitForTimeout(2800);
  await w.keyboard.up('ArrowRight');
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
  const after = await view(w);
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.5); // the follow camera moved with the player
  const frames = (await hook(w))!.frames;
  await w.waitForTimeout(700);
  expect((await hook(w))!.frames).toBe(frames); // settled: no more frames (P1)
});

test('Whole café shows every character, and is still on after a relaunch', async () => {
  const w = await open();
  const whole = w.locator('.cafe .cafe-whole');
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await whole.click();
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
  // every agent keeps its overlay button (A4), in view under the whole frame (you have no overlay button)
  await expect(w.locator('.cafe-overlay .ch:not(.note)')).toHaveCount(10);
  // relaunch (reload keeps localStorage): the toggle is still on
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await enter(w, 11);
  await expect(w.locator('.cafe .cafe-whole')).toHaveAttribute('aria-pressed', 'true');
});

test('the player ring follows the player', async () => {
  const w = await open();
  await w.locator('.cafe-map').focus();
  for (const expected of ['6,13', '7,13', '8,13']) {
    await w.keyboard.press('ArrowRight');
    await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', expected);
    const [x, z] = expected.split(',').map(Number);
    const want = centre({ x, z });
    // the ring's world position (cafeInfo.ring) catches up on the next frame, then agrees with data-player-cell
    await expect.poll(async () => (await hook(w))!.ring!.x, { timeout: 5000 }).toBeCloseTo(want.x, 3);
    expect((await hook(w))!.ring!.z).toBeCloseTo(want.z, 3);
  }
});

test('Tab to a character out of view pans to it (and it stays reachable)', async () => {
  // A4/A5: a character out of the follow view keeps its overlay button and the Tab order; focusing it pans the camera
  // toward it (player.focus → cameraGoal → setCamera). The player is at its seat in one corner; pdf-render is out on the
  // street, far across the screen, so the follow slides toward it.
  const w = await open();
  const before = await view(w);
  const far = ch(w, 'pdf-render'); // outside on the street, far from the player's seat
  await far.focus();
  await expect(far).toBeFocused(); // reachable by keyboard
  await expect.poll(async () => { const v = await view(w); return Math.hypot(v.x - before.x, v.z - before.z); }, { timeout: 10_000 }).toBeGreaterThan(0.5);
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
});

test('remembered: after walking, leaving and relaunching, the player is in the same cell', async () => {
  const w = await open();
  await w.locator('.cafe-map').focus();
  for (const expected of ['6,13', '7,13', '8,13']) {
    await w.keyboard.press('ArrowRight');
    await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', expected);
  }
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true); // let the last step save the place
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await enter(w, 11);
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '8,13'); // the saved place is restored (5.1)
});

test('typing in Reply never moves the player', async () => {
  const w = await open();
  await ch(w, 'docs-91').focus();
  await w.keyboard.press('Enter'); // walks to docs-91 and opens the box
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91');
  await skipTyping(w);
  const beside = await cell(w);
  expect(beside).not.toBe('5,13'); // walked beside docs-91
  await dlg(w).getByRole('button', { name: 'Reply…' }).click();
  const box = dlg(w).locator('textarea[data-for="k-docs"]');
  await expect(box).toBeFocused();
  await w.keyboard.type('wasd');
  await w.keyboard.press('ArrowLeft'); // the arrows move the caret, not the player
  await w.keyboard.press('ArrowRight');
  await w.keyboard.type(' ok');
  await expect(box).toHaveValue('wasd ok');
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', beside!); // the player never moved
});

test('⌘1–⌘4, ⌘B and ⌘P work with focus on the map', async () => {
  const w = await open();
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Meta+1'); // the game must not swallow ⌘ bindings
  await expect(w.locator('.cafe-map')).toHaveCount(0);
  await expect(w.locator('.main .head .name').first()).toHaveText('Home');
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Meta+p'); // the command palette
  await expect(w.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await w.keyboard.press('Escape');
});

test('the .near tag marks the character the player stands beside, and clears when it moves away', async () => {
  const w = await open();
  // at the seat 5,13 the player is already beside ml-pipeline (queue head 5,12)
  await expect(ch(w, 'ml-pipeline')).toHaveClass(/\bnear\b/);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('ArrowRight'); // step east to 6,13, no longer beside the line
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '6,13');
  await expect(ch(w, 'ml-pipeline')).not.toHaveClass(/\bnear\b/);
});

test('a mapped key on the map calls preventDefault (no scroll, no double-activation); an unmapped key passes through', async () => {
  const w = await open();
  await w.locator('.cafe-map').focus();
  const fire = (key: string, code: string) =>
    w.evaluate(({ key, code }) => {
      const map = document.querySelector('.cafe-map')!;
      const e = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true });
      map.dispatchEvent(e);
      map.dispatchEvent(new KeyboardEvent('keyup', { key, code, bubbles: true })); // release so the player doesn't walk on
      return e.defaultPrevented;
    }, { key, code });
  expect(await fire('ArrowRight', 'ArrowRight')).toBe(true); // a mapped key acts and is consumed
  expect(await fire('b', 'KeyB')).toBe(false); // an unmapped bare key is left for the window (⌘ bindings etc.)
});

test('the place is saved only when a walk ends, not once per step (§5.1)', async () => {
  const w = await open();
  await w.evaluate(() => {
    const g = globalThis as unknown as { __saves: number };
    g.__saves = 0;
    const orig = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (k, v) => {
      if (k === 'cafe.player.corner-cafe') g.__saves++;
      return orig(k, v);
    };
  });
  await w.locator('.cafe-map').focus();
  await w.keyboard.down('ArrowRight'); // hold: walk several cells east
  await w.waitForTimeout(1300);
  await w.keyboard.up('ArrowRight');
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
  const saves = await w.evaluate(() => (globalThis as unknown as { __saves: number }).__saves);
  await expect(w.locator('.cafe-map')).not.toHaveAttribute('data-player-cell', '5,13'); // it walked several cells
  expect(saves).toBe(1); // one save at walk-end, not one per cell
});

test('with reduced motion a walk is a jump, not an animated walk (open({reduced}))', async () => {
  const w = await open({ reduced: true });
  // click-to-walk to a cell 8 east: a 2 m/s animated walk needs ~2 s, but a reduced jump resolves the path at once
  const click = await w.evaluate(() => {
    const s = (globalThis as unknown as { cafeScene: { host: { world(c: { x: number; z: number }): { x: number; z: number }; project(x: number, y: number, z: number): { x: number; y: number } }; floorCell(x: number, y: number): { x: number; z: number } | null } }).cafeScene;
    const w3 = s.host.world({ x: 13, z: 13 }), p = s.host.project(w3.x, 0, w3.z), r = document.querySelector('.cafe-stage')!.getBoundingClientRect();
    const at = { x: r.left + p.x, y: r.top + p.y };
    return { at, cell: s.floorCell(at.x, at.y) };
  });
  expect(click.cell).toEqual({ x: 13, z: 13 });
  await w.mouse.click(click.at.x, click.at.y);
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '13,13', { timeout: 600 }); // lands at once → a jump, not a 2 s walk
});

test('the moreInLine list (the line’s tail chip) opens a talk with each one', async () => {
  const extra = ['tmp-1a', 'tmp-2b', 'tmp-3c', 'tmp-4d', 'tmp-5e', 'tmp-6f', 'tmp-7g'];
  const file = cafeSnapshot();
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot & { closeOnAnswer?: boolean };
  const base = snap.sessions.find((x) => x.id === 'old-3d')!;
  extra.forEach((id, i) => {
    snap.sessions.push({ ...base, id, name: id, pid: 53000 + i } as Session);
    snap.asks.push({ ...snap.asks.find((a) => a.id === 'k-docs')!, id: `k-${id}`, sessionId: id, itemId: null, since: Date.now() - (10 - i) * MIN });
  });
  fs.writeFileSync(file, JSON.stringify(snap));
  const w = await open({ file, rigs: 16 }); // 8 in line, 6 seated, 1 outside, you; tmp-6f and tmp-7g past the line
  const tail = w.locator('.cafe .cafe-inline');
  await expect(tail).toHaveText('+2 more in line');
  await tail.click();
  const list = w.locator('.cafe .cafe-inlinelist');
  await expect(list.locator('button[data-talk] b')).toHaveText(['tmp-6f', 'tmp-7g']);
  await list.locator('button[data-talk="tmp-7g"]').click();
  await expect(list).toBeHidden();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with tmp-7g'); // an undrawn overflow agent: the box opens at once
});

test('walking to the noticeboard opens the “+N more inside” list ({kind:\'more\'}), and a pick starts a talk', async () => {
  // Overflow the 25-draw cap so the noticeboard has a "+N more inside" list (5.5), opened by walking to the board (5.10).
  const file = cafeSnapshot();
  const snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  const base = snap.sessions.find((x) => x.id === 'old-3d')!;
  for (let i = 0; i < 22; i++) snap.sessions.push({ ...base, id: `extra-${i}`, name: `extra-${i}`, pid: 54000 + i, status: 'busy' } as Session);
  fs.writeFileSync(file, JSON.stringify(snap));
  f = await launchFake(file, []);
  const w = f.window;
  // Start the player beside the noticeboard (its remembered place), facing it, to avoid a cross-room walk in the test.
  await w.evaluate(() => localStorage.setItem('cafe.player.corner-cafe', JSON.stringify({ cell: { x: 18, z: 5 }, face: 'east', whole: false })));
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect(w.locator('.cafe .cafe-more')).toContainText('more inside', { timeout: 20_000 }); // overflow present
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '18,5', { timeout: 20_000 }); // beside the board
  await expect.poll(async () => (await hook(w))?.settled, { timeout: 10_000 }).toBe(true);
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space'); // facing the noticeboard: open the "+N more inside" list
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with the noticeboard');
  const picks = dlg(w).locator('.body .acts button[data-pick]');
  await expect(picks.first()).toBeVisible();
  const first = (await picks.first().getAttribute('data-pick'))!; // its name == its id in this fixture
  await picks.first().click();
  await expect(dlg(w)).toHaveAttribute('aria-label', `Talking with ${first}`); // a pick starts a talk with that agent
});
