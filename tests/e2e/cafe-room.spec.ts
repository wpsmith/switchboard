// The Café's room, rendered once, its text equivalent and the agents chip (plan Task T1.7).
// MOCK: FakeCore. No Testcontainers: nothing external.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeFixture } from './home-fixture';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import type { Ask, Machine, Session, Snapshot } from '../../src/shared/types';
import { TEN } from './cafe-fixture';

const MIN = 60_000;
const NOTICE = "The café needs 3D graphics, which aren't available right now.";
const SENTENCE = '3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing, 1 outside. devbox is signed out.';
/** The same with cafeArchivedShown 0: pdf-render is away, listed in the chip under Outside. */
const SENTENCE_AWAY = '3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing. devbox is signed out.';

/**
 * Ten invented agents on This Mac and devbox (signed out): three in line (two blocked, then one that went ahead),
 * four working (eval-12 on devbox, so offline), two relaxing and pdf-render archived. homeFixture gives the rest.
 */
function cafeFixture(archivedShown = 5): string {
  const snap = JSON.parse(fs.readFileSync(homeFixture({ settings: { beta: { cafe: true, cafeArchivedShown: archivedShown } } }), 'utf8')) as Snapshot & { threads: object; feed: unknown[] };
  const now = Date.now(), ago = (m: number) => now - m * MIN;
  const machines: Machine[] = [
    { id: 'local', label: 'This Mac', state: 'connected', since: ago(600), enabled: true },
    { id: 'devbox', label: 'devbox', state: 'signed-out', since: ago(50), enabled: true, cloud: 'aws', awsProfile: 'dev', awsRegion: 'eu-west-1' }
  ];
  const session = (name: string, status: Session['status'], extra: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: `/Users/me/Projects/demo/${name}`, transcriptPath: `/Users/me/.claude/projects/-Users-me-Projects-demo-${name}/${name}.jsonl`,
    pid: 53000 + name.length, status, target: { kind: 'tmux', machine: 'local', pane: '%1', label: `${name}:0` }, muted: false, lastActivity: ago(5), seenAt: ago(5), ...extra
  });
  const sessions = [
    session('ml-pipeline', 'idle'), session('question-bot', 'idle'), session('docs-91', 'busy'),
    session('api-7a', 'busy'), session('eval-12', 'busy', { machine: 'devbox' }), session('ingest-4c', 'busy'), session('web-b8', 'busy'),
    session('old-3d', 'idle'), session('etl-nightly', 'idle'), session('pdf-render', 'idle', { archivedAt: ago(10) })
  ];
  const ask = (id: string, a: Partial<Ask> & Pick<Ask, 'kind' | 'machine' | 'question' | 'blocked' | 'since'>): Ask =>
    ({ id, sessionId: null, itemId: null, context: '', options: [], state: 'open', answerItemId: null, closedAt: null, ...a });
  const asks: Ask[] = [
    ask('k-devbox', { kind: 'machine', machine: 'devbox', question: 'AWS sign-in expired.', blocked: true, since: ago(50) }),
    ask('k-docs', { kind: 'text', sessionId: 'docs-91', machine: 'local', question: 'I assumed ISO dates and carried on.', blocked: false, since: ago(40) }),
    ask('k-ml', { kind: 'permission', sessionId: 'ml-pipeline', machine: 'local', question: 'Run the migration?', options: ['Yes', 'No'], blocked: true, since: ago(30) }),
    ask('k-q', { kind: 'question-prompt', sessionId: 'question-bot', machine: 'local', question: 'Which runner?', options: ['Vitest', 'Jest'], blocked: true, since: ago(20) }),
    ask('k-q2', { kind: 'text', sessionId: 'question-bot', machine: 'local', question: 'And a second one.', blocked: true, since: ago(10) })
  ];
  Object.assign(snap, { machines, sessions, asks, reviews: [], threads: {}, feed: [] });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-cafe-')), 'cafe.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

/** FakeCore on the café fixture; extraArgs are Chromium switches, such as turning the GPU off. */
const launchCafe = (extraArgs: string[] = [], file = cafeFixture()): Promise<FakeApp> => launchFake(file, extraArgs);

const rigs = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeRigs?: number }) | null)?.cafeRigs ?? 0);
const frames = (w: Page) => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null)?.cafeFrames ?? 0);

let f: FakeApp;
test.afterEach(async () => f?.close());

test('the room renders, its characters arrive, then nothing', async () => {
  f = await launchCafe();
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await expect(w.locator('.cafe-notice')).toBeHidden();
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBe(11); // ten agents and you, each a render as it's dressed (T2.7)
  await w.waitForTimeout(500);
  const settled = await frames(w);
  const info = await w.evaluate(() => {
    const c = document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeInfo: { calls: number; triangles: number }; cafeTimers: number };
    return { cafeInfo: c.cafeInfo, cafeTimers: c.cafeTimers };
  });
  expect(info.cafeInfo.calls).toBeGreaterThan(50); // the floor, walls, furniture and street were drawn
  expect(info.cafeInfo.triangles).toBeGreaterThan(1000);
  expect(info.cafeTimers).toBe(0);
  await w.waitForTimeout(2000);
  expect(await frames(w)).toBe(settled);
});

test('the game root is aria-live off and the sentence is right', async () => {
  const file = cafeFixture();
  f = await launchCafe([], file);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect(w.locator('.main .hpane.cafe[aria-live="off"]')).toHaveCount(1);
  const live = w.locator('.cafe .cafe-live');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  await expect(live).toHaveText(SENTENCE);
  await expect(w.locator('.cafe canvas')).toHaveAttribute('aria-hidden', 'true');
  await expect(w.locator('.cafe-map')).toHaveAttribute('aria-label', 'Corner Café. Arrow keys or WASD walk; Space or Enter talks; Q opens your quests.');
  await expect(w.locator('.cafe .hint3d')).toHaveText('WASD or arrows to walk (the camera follows) · click the floor to go there · Space to talk · Q quests');
  // A Snapshot that changes the facts rewrites the sentence: question-bot's asks close
  const { asks } = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  await patchSnapshot(f.app, { asks: asks.filter((a) => a.sessionId !== 'question-bot') });
  await expect(live).toHaveText('2 waiting in line: ml-pipeline, docs-91. 4 working, 3 relaxing, 1 outside. devbox is signed out.');
});

test('the chip lists the agents not drawn, the away ones under Outside, and each opens its thread', async () => {
  // T2.7 draws all ten here, so the chip has only pdf-render, away with cafeArchivedShown 0 (5.5): "1 outside" (T2.8's ruling)
  f = await launchCafe([], cafeFixture(0));
  const w = f.window;
  await w.keyboard.press('Meta+4');
  const chip = w.locator('.cafe .cafe-more');
  await expect(chip).toHaveText('1 outside');
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  const list = w.locator('.cafe .cafe-morelist');
  await expect(list).toBeVisible();
  const rows = list.locator('button[data-open]');
  await expect(rows).toHaveText(['pdf-renderThis Macoutside (archived)']);
  await expect(list.locator('h3')).toHaveText('Outside');
  const names = await rows.locator('b').allTextContents();
  for (const name of names) {
    if (!(await list.isVisible())) {
      await w.keyboard.press('Meta+4');
      await chip.click();
    }
    await list.locator(`button[data-open="${name}"]`).click();
    await expect(w.locator('.main .head .name').first()).toHaveText(name);
    await expect(w.locator('.cafe')).toHaveCount(0);
  }
});

test('with the GPU off, the notice shows and the chip still opens a thread', async () => {
  f = await launchCafe(['--disable-gpu', '--disable-software-rasterizer'], cafeFixture(0));
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect(w.locator('.cafe-notice')).toHaveText(NOTICE);
  await expect(w.locator('.cafe-notice')).toBeVisible();
  await expect(w.locator('.cafe-live')).toHaveText(SENTENCE_AWAY);
  expect(await w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0)).toBe(0);
  await w.locator('.cafe .cafe-more').click();
  await w.locator('.cafe .cafe-morelist button[data-open="pdf-render"]').click();
  await expect(w.locator('.main .head .name').first()).toHaveText('pdf-render');
});

test('leaving before it loads leaves nothing behind (Review Focus 1)', async () => {
  f = await launchCafe([], cafeFixture(0));
  const w = f.window;
  const gone = async () => {
    await w.waitForTimeout(2000);
    await expect(w.locator('canvas')).toHaveCount(0);
    await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
    expect(await w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0)).toBe(0);
  };
  // ⌘4 then ⌘1 within one task, before the chunk has loaded
  await w.evaluate(() => {
    for (const key of ['4', '1']) document.dispatchEvent(new KeyboardEvent('keydown', { key, code: `Digit${key}`, metaKey: true, bubbles: true, cancelable: true }));
  });
  await gone();
  // The chunk loaded and the room drawn, then left while its models (and characters) are still loading
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await w.keyboard.press('Meta+1');
  await gone();
  const drawn = await w.evaluate(() => new Promise<number>((done) => {
    const views = document.querySelector('.views')!;
    new MutationObserver((_, o) => {
      const canvas = document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames?: number }) | null;
      if (!canvas) return;
      o.disconnect();
      views.querySelector<HTMLButtonElement>('[data-mode="home"]')!.click();
      done(canvas.cafeFrames ?? 0);
    }).observe(document.querySelector('.main')!, { childList: true, subtree: true });
    views.querySelector<HTMLButtonElement>('[data-mode="cafe"]')!.click();
  }));
  expect(drawn).toBe(0); // it left before the first frame, with the models still loading
  await gone();
  // Opening an agent's thread from the Café leaves it too
  await w.keyboard.press('Meta+4');
  await expect.poll(() => rigs(w), { timeout: 20_000 }).toBe(10); // nine agents (pdf-render is away) and you
  await w.locator('.cafe .cafe-more').click();
  await w.locator('.cafe .cafe-morelist button[data-open="pdf-render"]').click();
  await expect(w.locator('.main .head .name').first()).toHaveText('pdf-render');
  await w.waitForTimeout(500);
  await expect(w.locator('canvas')).toHaveCount(0);
  expect(await w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0)).toBe(0);
});

test('Settings over the Café keeps it: the same canvas, no rebuild', async () => {
  f = await launchCafe();
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await expect.poll(() => frames(w), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  await w.evaluate(() => ((document.querySelector('.cafe canvas') as HTMLCanvasElement & { mark?: number }).mark = 7));
  await w.locator('.bar .gear').click();
  await expect(w.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await patchSnapshot(f.app, { reviews: [] }); // a Snapshot while the modal is open redraws the pane behind it
  await w.waitForTimeout(500);
  expect(await w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { mark?: number }) | null)?.mark)).toBe(7);
  expect(await w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers)).toBe(1);
});

test('TEN exports exact session counts per state (cafe-fixture sanity)', () => {
  // Exact counts, not >= checks (ruling 21)
  expect(TEN.queued.length).toBe(3);
  expect(TEN.working.length).toBe(4);
  expect(TEN.resting.length).toBe(2);
  expect(TEN.archived.length).toBe(1);

  // Single agents
  expect(typeof TEN.away).toBe('string');
  expect(typeof TEN.pending).toBe('string');
  expect(typeof TEN.ended).toBe('string');
  expect(typeof TEN.trashed).toBe('string');

  // Specific IDs
  expect(TEN.queued).toEqual(['ml-pipeline', 'question-bot', 'docs-91']);
  expect(TEN.working).toEqual(['api-7a', 'eval-12', 'ingest-4c', 'web-b8']);
  expect(TEN.resting).toEqual(['old-3d', 'etl-nightly']);
  expect(TEN.archived).toEqual(['pdf-render']);
  expect(TEN.away).toBe('log-rotate');
  expect(TEN.pending).toBe('api-7a');
  expect(TEN.ended).toBe('backup-3f');
  expect(TEN.trashed).toBe('sync-7b');
});
