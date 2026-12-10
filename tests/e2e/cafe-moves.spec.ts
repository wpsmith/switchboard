// The director plays moves (plan Task T3.7, spec 5.2, 5.5, 5.7, 5.14): walk-ins, thank-yous, the line reordering,
// leaving, and teams. MOCK: FakeCore. No Testcontainers: the Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot, chars } from './cafe-fixture';
import { thanksLine } from '../../src/renderer/cafe/words';
import type { Session, Snapshot } from '../../src/shared/types';
import type { CafeTheme } from '../../src/renderer/cafe/theme';

type Fixture = Snapshot & { threads: Record<string, unknown>; closeOnAnswer?: boolean };
const THEME = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../src/renderer/cafe/themes/corner-cafe/theme.json'), 'utf8')) as CafeTheme;
const PRIYA = THEME.cast.regulars.find((r) => r.name === 'Priya')!; // ml-pipeline's character (cafe-talk.spec)
const TABLE_SEATS = ['7,9', '9,9', '11,9', '13,9', '15,9', '17,9', '16,13', '18,13'];
const REST_SEATS = ['3,7', '3,9', '3,10', '11,5', '12,5', '13,5', '15,5'];

type Hooked = HTMLCanvasElement & { cafeRigs: number; cafeSettled: boolean; cafeMoves: { id: string; kind: string }[] };
const hook = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as Hooked | null;
  return c ? { rigs: c.cafeRigs, settled: c.cafeSettled, moves: c.cafeMoves } : null;
});
const played = async (w: Page) => (await hook(w))?.moves ?? [];
const settled = async (w: Page) => (await hook(w))?.settled;
const at = async (w: Page, id: string) => {
  const c = (await chars(w)).find((x) => x.id === id);
  return c && `${c.state} ${c.cell}`;
};
const ch = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
const transformOf = (w: Page, id: string) => ch(w, id).evaluate((b) => (b as HTMLElement).style.transform);
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;
function fixture(): string {
  const file = cafeSnapshot(), snap = read(file);
  snap.closeOnAnswer = true;
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}
const newSession = (id: string, machine: string, over: Partial<Session> = {}): Session => ({
  id, machine, name: id, cwd: `/Users/me/Projects/demo/${id}`, transcriptPath: `/Users/me/.claude/projects/demo/${id}.jsonl`, pid: 53001, status: 'busy',
  target: { kind: 'tmux', machine, pane: '%40', label: `${id}:0` }, muted: false, lastActivity: Date.now(), seenAt: Date.now(), ...over
});

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Opens the Café and waits until the ten agents and you are in the scene and it's still. */
async function open(file: string): Promise<Page> {
  f = await launchFake(file);
  return enter(f.window, 11);
}
async function enter(w: Page, rigs: number): Promise<Page> {
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  await expect.poll(async () => (await hook(w))?.rigs, { timeout: 20_000 }).toBe(rigs);
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  return w;
}
/** Seats the first in line with Space on the map, then closes the box (the guest stays). */
async function seatFirst(w: Page): Promise<void> {
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space');
  await expect(w.locator('.cafe-dlg')).toBeVisible();
  await w.keyboard.press('Escape');
  await expect(w.locator('.cafe-dlg')).toBeHidden();
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
}

test('a new session walks in through the door', async () => {
  const file = fixture();
  const w = await open(file);
  expect(await played(w)).toEqual([]); // the visit's first draw places everyone
  await patchSnapshot(f!.app, { sessions: [...read(file).sessions, newSession('new-1', 'local')] });
  await expect.poll(async () => (await played(w)).at(-1), { timeout: 20_000 }).toEqual({ id: 'new-1', kind: 'enter' });
  const start = await transformOf(w, 'new-1');
  expect(await settled(w)).toBe(false); // walking
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
  expect(await transformOf(w, 'new-1')).not.toBe(start); // its button walked with it
  const [state, cell] = (await at(w, 'new-1'))!.split(' ');
  expect(state).toBe('working');
  expect(TABLE_SEATS).toContain(cell);
  expect(await played(w)).toEqual([{ id: 'new-1', kind: 'enter' }]);
});

test('no parade: reloading the window, and a machine reconnecting, log no enter', async () => {
  const file = fixture();
  const w = await open(file);
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await enter(w, 11);
  expect(await played(w)).toEqual([]);
  // gpu-runner comes back with a session that wasn't there before: it's placed, not walked in
  const snap = read(file);
  await patchSnapshot(f!.app, {
    machines: snap.machines.map((m) => (m.id === 'gpu-runner' ? { ...m, state: 'connected' } : m)),
    sessions: [...snap.sessions, newSession('gpu-2', 'gpu-runner')]
  });
  await expect.poll(async () => (await hook(w))?.rigs, { timeout: 20_000 }).toBe(12);
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  expect(await played(w)).toEqual([]);
  expect(TABLE_SEATS).toContain((await at(w, 'gpu-2'))!.split(' ')[1]);
});

test('flipping the quest log’s sort walks the queued to swapped places, leaves the seated one, and matches Home again', async () => {
  const w = await open(fixture());
  await seatFirst(w);
  expect(await at(w, 'ml-pipeline')).toBe('atTable 6,13');
  expect(await played(w)).toEqual([{ id: 'ml-pipeline', kind: 'walk' }, { id: 'question-bot', kind: 'walk' }, { id: 'docs-91', kind: 'walk' }]);
  await w.evaluate(() => ((document.querySelector('.cafe canvas') as Hooked).cafeMoves.length = 0));
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.getByRole('complementary', { name: 'Quests' }).getByRole('button', { name: 'by Newest' }).click();
  await expect.poll(() => played(w)).toEqual([{ id: 'question-bot', kind: 'walk' }, { id: 'docs-91', kind: 'walk' }]);
  expect(await at(w, 'docs-91')).toBe('queued 5,12');
  expect(await at(w, 'question-bot')).toBe('queued 5,11');
  expect(await at(w, 'ml-pipeline')).toBe('atTable 6,13');
  await expect.poll(() => settled(w), { timeout: 10_000 }).toBe(true);
  const line = await w.locator('.cafe-overlay .ch[data-state="queued"]').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.id));
  await w.keyboard.press('Meta+1');
  await w.locator('.feed article.fc[data-card]').first().waitFor();
  const cards = await w.locator('.feed article.fc[data-card]').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.card));
  const sessionOf: Record<string, string> = { 'k-question': 'question-bot', 'k-docs': 'docs-91' }; // k-ml is at the table
  expect(cards.filter((c) => c! in sessionOf).map((c) => sessionOf[c!])).toEqual(line);
  expect(line).toEqual(['docs-91', 'question-bot']);
});

test('an answered ask: thank, then a walk to its seat, and the next in line steps up but is not seated', async () => {
  const file = fixture();
  const w = await open(file);
  expect(await at(w, 'ml-pipeline')).toBe('queued 5,12'); // first in line
  await patchSnapshot(f!.app, { asks: read(file).asks.map((a) => (a.id === 'k-ml' ? { ...a, state: 'answered', closedAt: Date.now() } : a)) });
  // the thanks line over its head, the theme's seeded pick for its character, while the beat plays
  await expect(ch(w, 'ml-pipeline').locator('.mk.thanks')).toHaveText(thanksLine(PRIYA.id, THEME.copy.thanks));
  expect(await played(w)).toEqual([{ id: 'ml-pipeline', kind: 'thank' }, { id: 'question-bot', kind: 'walk' }, { id: 'docs-91', kind: 'walk' }]);
  await expect(ch(w, 'ml-pipeline').locator('.mk.thanks')).toHaveCount(0, { timeout: 5000 });
  await expect(ch(w, 'ml-pipeline').locator('.mk.idle')).toHaveText('z');
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
  const [state, cell] = (await at(w, 'ml-pipeline'))!.split(' ');
  expect(state).toBe('resting');
  expect(REST_SEATS).toContain(cell);
  expect(await at(w, 'question-bot')).toBe('queued 5,12'); // stepped up, but nobody is called to the table
  expect(await at(w, 'docs-91')).toBe('queued 5,11');
});

test('an archived agent walks out to the street', async () => {
  const file = fixture();
  const w = await open(file);
  await patchSnapshot(f!.app, { sessions: read(file).sessions.map((s) => (s.id === 'old-3d' ? { ...s, archivedAt: Date.now() } : s)) });
  // the newest archived takes the street; the one it pushes past cafeArchivedShown fades away where it stands
  await expect.poll(() => played(w)).toEqual([{ id: 'old-3d', kind: 'walk' }, { id: 'pdf-render', kind: 'fade' }]);
  expect(await settled(w)).toBe(false);
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
  expect(await at(w, 'old-3d')).toBe('outside 4,1');
  expect(await at(w, 'pdf-render')).toBeUndefined();
  expect((await hook(w))?.rigs).toBe(10);
  await expect(ch(w, 'old-3d')).toHaveAttribute('aria-label', /outside \(archived\)/);
});

test('teams: patching parentId on a session whose parent is idle walks the parent behind the child, saying "waiting on ‹name›"; the child going idle walks it back', async () => {
  const file = fixture();
  const w = await open(file);
  const snap = read(file);
  expect(await at(w, 'old-3d')).toBe('resting 3,10');
  await patchSnapshot(f!.app, { sessions: snap.sessions.map((s) => (s.id === 'api-7a' ? { ...s, parentId: 'old-3d' } : s)) });
  await expect.poll(() => played(w)).toEqual([{ id: 'old-3d', kind: 'walk' }]);
  await expect(ch(w, 'old-3d')).toHaveAttribute('aria-label', /waiting on api-7a/);
  await expect(ch(w, 'old-3d').locator('.mk.link')).toHaveCount(1);
  const [x, z] = (await at(w, 'old-3d'))!.split(' ')[1]!.split(',').map(Number);
  expect(Math.abs(x! - 17) + Math.abs(z! - 9)).toBe(1); // a cell from api-7a, at 17,9
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
  // the child goes idle: no link, and the parent walks back to its seat
  await patchSnapshot(f!.app, { sessions: snap.sessions.map((s) => (s.id === 'api-7a' ? { ...s, parentId: 'old-3d', status: 'idle' } : s)) });
  await expect.poll(async () => (await played(w)).filter((m) => m.id === 'old-3d')).toEqual([{ id: 'old-3d', kind: 'walk' }, { id: 'old-3d', kind: 'walk' }]);
  await expect(ch(w, 'old-3d')).not.toHaveAttribute('aria-label', /waiting on/);
  expect(await at(w, 'old-3d')).toBe('resting 3,10');
  await expect.poll(() => settled(w), { timeout: 15_000 }).toBe(true);
});
