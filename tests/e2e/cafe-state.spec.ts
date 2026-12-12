// The still game: characters at their spots, the overlay, the header pills and the archived street (plan Task T2.7).
// MOCK: FakeCore. No Testcontainers: the Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot, chars, TEN } from './cafe-fixture';
import type { Session, Settings, Snapshot } from '../../src/shared/types';

type Fixture = Snapshot & { threads: Record<string, unknown> };
const MIN = 60_000;
const SENTENCE = '3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing, 1 outside. devbox is signed out.';
const TABLE_SEATS = ['7,9', '9,9', '11,9', '13,9', '15,9', '17,9', '16,13', '18,13'];
const REST_SEATS = ['3,7', '3,9', '3,10', '11,5', '12,5', '13,5', '15,5'];

/** The TEN fixture, edited before launch (eval-12 moved to devbox, a name changed, more archived, …). */
function fixture(edit: (s: Fixture) => void = () => {}, o: Parameters<typeof cafeSnapshot>[0] = {}): string {
  const file = cafeSnapshot(o), snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;
  edit(snap);
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;

const canvasOf = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames: number; cafeRigs: number }) | null;
  return c ? { frames: c.cafeFrames, rigs: c.cafeRigs } : null;
});
const renderers = (w: Page) => w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0);

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Opens the Café on `file` and waits until `rigs` characters (the agents and you) are in the scene. */
async function open(file: string, rigs: number, args: string[] = []): Promise<Page> {
  f = await launchFake(file, args);
  const w = f.window;
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  if (rigs) await expect.poll(async () => (await canvasOf(w))?.rigs, { timeout: 20_000 }).toBe(rigs);
  return w;
}
const byId = async (w: Page) => Object.fromEntries((await chars(w)).map((c) => [c.id, `${c.state} ${c.cell}`]));

test('ten agents in every state are at the right spots', async () => {
  const w = await open(fixture(), 11); // ten agents and you
  const at = await byId(w);
  expect(Object.keys(at).sort()).toEqual([...TEN.queued, ...TEN.working, ...TEN.resting, ...TEN.archived].sort());
  // the line, in Home's order (oldest first), on queue cells 0..2
  expect(TEN.queued.map((id) => at[id])).toEqual(['queued 5,12', 'queued 5,11', 'queued 5,10']);
  // the four working at table seats (table-5, table-4, table-7, table-6), the two resting at the counter and the couch,
  // each seat from seed % free seats (5.6)
  expect(TEN.working.map((id) => at[id])).toEqual(['working 17,9', 'working 18,13', 'working 15,9', 'working 16,13']);
  expect(TEN.resting.map((id) => at[id])).toEqual(['resting 3,10', 'resting 13,5']);
  const cell = (id: string) => at[id]!.split(' ')[1]!;
  expect(TEN.working.map(cell).every((c) => TABLE_SEATS.includes(c))).toBe(true);
  expect(TEN.resting.map(cell).every((c) => REST_SEATS.includes(c))).toBe(true);
  // the archived one stands on the first outside cell; away, ended and trashed aren't drawn
  expect(at['pdf-render']).toBe('outside 4,1');
  for (const id of [TEN.away, TEN.ended, TEN.trashed]) expect(at[id]).toBeUndefined();
  // you, at your table's player seat, as the theme's own host
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13');
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-look', 'male-d|1,2=#4a3024;15,2=#0e7c74');
  // the noticeboard's note for devbox
  await expect(w.locator('.cafe-overlay .ch.note')).toHaveText('devbox is signed out');
});

test('the line follows home.sortOrder newest, matching Home’s Needs you', async () => {
  const file = fixture(() => {}, { settings: { home: { sortOrder: 'newest' } } as Partial<Settings> });
  const w2 = await open(file, 11);
  const at = await byId(w2);
  expect(['docs-91', 'question-bot', 'ml-pipeline'].map((id) => at[id])).toEqual(['queued 5,12', 'queued 5,11', 'queued 5,10']);
  const line = await w2.locator('.cafe-overlay .ch[data-state="queued"]').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.id));
  await w2.keyboard.press('Meta+1');
  const cards = await w2.locator('.feed article.fc[data-card]').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.card));
  const sessionOf: Record<string, string> = { 'k-ml': 'ml-pipeline', 'k-question': 'question-bot', 'k-docs': 'docs-91' };
  expect(cards.filter((c) => c! in sessionOf).map((c) => sessionOf[c!])).toEqual(line);
  expect(line).toEqual(['docs-91', 'question-bot', 'ml-pipeline']);
});

test('accessible names read as A3 says, and the offline one says devbox offline', async () => {
  const file = fixture((s) => {
    s.sessions.find((x) => x.id === 'eval-12')!.machine = 'devbox';
  });
  const w = await open(file, 11);
  const name = (id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`).getAttribute('aria-label');
  // regulars where one is free; Kiri, Milo and Vera are patrons, because ended and archived agents hold regulars too (Q4)
  expect(await name('ml-pipeline')).toBe('ml-pipeline, first in line, blocked on you, permission prompt, on This Mac. Priya');
  expect(await name('question-bot')).toBe('question-bot, second in line, blocked on you, question prompt, on This Mac. Dot');
  expect(await name('docs-91')).toBe('docs-91, third in line, blocked on you, on This Mac. Kiri'); // its kind words are "Blocked on you": said once
  expect(await name('ingest-4c')).toBe('ingest-4c, working, on This Mac. Vera');
  expect(await name('old-3d')).toBe('old-3d, relaxing, on This Mac. Amara');
  expect(await name('pdf-render')).toBe('pdf-render, outside (archived), on This Mac. Margot');
  expect(await name('web-b8')).toBe('web-b8, working, offline, on gpu-runner. Milo');
  expect(await name('eval-12')).toBe('eval-12, working, offline, on devbox. Noor');
  // the name tag: the character, the agent, then the machine chip saying it's offline
  const tag = w.locator('.cafe-overlay .ch[data-id="eval-12"] .tag');
  await expect(tag.locator('.cn')).toHaveText('Noor');
  await expect(tag.locator('.an')).toHaveText('eval-12');
  await expect(tag.locator('.mach')).toHaveText('devbox offline');
  await expect(w.locator('.cafe-overlay .ch[data-id="eval-12"] .mk')).toHaveText('offline');
  await expect(w.locator('.cafe-overlay .ch[data-id="ingest-4c"] .mach')).toHaveText('This Mac');
});

test('the text equivalent’s sentence is right', async () => {
  const file = fixture();
  const w = await open(file, 11);
  await expect(w.locator('.cafe .cafe-live')).toHaveText(SENTENCE);
  const snap = read(file);
  await patchSnapshot(f!.app, { asks: snap.asks.filter((a) => a.sessionId !== 'question-bot') });
  await expect(w.locator('.cafe .cafe-live')).toHaveText('2 waiting in line: ml-pipeline, docs-91. 4 working, 3 relaxing, 1 outside. devbox is signed out.');
  await expect.poll(async () => (await chars(w)).find((c) => c.id === 'question-bot')?.state).toBe('resting');
});

test('7 archived: 5 stand outside; cafeArchivedShown 0 empties the street and the chip lists all 7 under Outside', async () => {
  const extra = ['tmp-1a', 'tmp-2b', 'tmp-3c', 'tmp-4d', 'tmp-5e'];
  const file = fixture((s) => {
    const base = s.sessions.find((x) => x.id === 'pdf-render')!;
    // pdf-render was archived 290 min ago and log-rotate 340; these five between 10 and 50 min ago, newest first
    extra.forEach((id, i) => s.sessions.push({ ...base, id, name: id, archivedAt: Date.now() - (10 + 10 * i) * MIN } as Session));
  }, { archived: 5 });
  const w = await open(file, 15); // nine inside, five outside, and you
  const at = await byId(w);
  expect(['tmp-1a', 'tmp-2b', 'tmp-3c', 'tmp-4d', 'tmp-5e'].map((id) => at[id])).toEqual(['outside 4,1', 'outside 6,1', 'outside 7,1', 'outside 9,1', 'outside 10,2']);
  expect(at['pdf-render']).toBeUndefined();
  const chip = w.locator('.cafe .cafe-more');
  await expect(chip).toHaveText('2 outside');
  await chip.click();
  await expect(w.locator('.cafe-morelist h3')).toHaveText('Outside');
  await expect(w.locator('.cafe-morelist button[data-open] b')).toHaveText(['log-rotate', 'pdf-render']); // the oldest archived first
  await expect(w.locator('.cafe .cafe-live')).toHaveText('3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing, 5 outside. devbox is signed out.');
  // cafeArchivedShown 0: nobody outside, all seven listed
  const snap = read(file);
  await patchSnapshot(f!.app, { settings: { ...snap.settings, beta: { ...snap.settings.beta!, cafeArchivedShown: 0 } } });
  await expect.poll(async () => (await canvasOf(w))?.rigs).toBe(10);
  expect(Object.values(await byId(w)).filter((v) => v.startsWith('outside'))).toEqual([]);
  await expect(w.locator('.cafe-morelist button[data-open] b')).toHaveText(['log-rotate', 'pdf-render', 'tmp-5e', 'tmp-4d', 'tmp-3c', 'tmp-2b', 'tmp-1a']);
  await expect(w.locator('.cafe .cafe-live')).toHaveText('3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing. devbox is signed out.');
});

test('a name with markup stays text (Review Focus 3)', async () => {
  const file = fixture((s) => {
    s.sessions.find((x) => x.id === 'old-3d')!.name = '<b>x</b>';
  });
  const w = await open(file, 11);
  await expect(w.locator('.cafe-overlay b')).toHaveCount(0);
  const label = await w.locator('.cafe-overlay .ch[data-id="old-3d"]').getAttribute('aria-label');
  expect(label).toBe('<b>x</b>, relaxing, on This Mac. Amara');
  await expect(w.locator('.cafe-overlay .ch[data-id="old-3d"] .an')).toHaveText('<b>x</b>');
});

test('after a relaunch every agent has the same character', async () => {
  const file = fixture();
  const w = await open(file, 11);
  const who = async () => Object.fromEntries(await w.locator('.cafe-overlay .ch[data-id][data-state]').evaluateAll((bs) =>
    bs.map((b) => [(b as HTMLElement).dataset.id, b.getAttribute('aria-label')!.split('. ').at(-1)])));
  const first = await who();
  const stored = await w.evaluate(() => localStorage.getItem('cafe.cast.corner-cafe'));
  // twelve sessions hold a regular (all but the trashed one), and the eight regulars went to eight of them
  const claims = Object.values(JSON.parse(stored!) as Record<string, string>);
  expect(claims.length).toBe(8);
  expect(new Set(claims).size).toBe(8);
  // a reload is a relaunch for the window: localStorage stays, the module state doesn't
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await w.keyboard.press('Meta+4');
  await expect.poll(async () => (await canvasOf(w))?.rigs, { timeout: 20_000 }).toBe(11);
  expect(await who()).toEqual(first);
  expect(await w.evaluate(() => localStorage.getItem('cafe.cast.corner-cafe'))).toBe(stored);
  // the stored claim wins over the seed: swap two agents' regulars, relaunch, and they swap characters
  const map = JSON.parse(stored!) as Record<string, string>;
  const [a, b] = Object.keys(map).filter((id) => id in first); // two drawn agents holding regulars
  [map[a!], map[b!]] = [map[b!]!, map[a!]!];
  await w.evaluate((m) => localStorage.setItem('cafe.cast.corner-cafe', m), JSON.stringify(map));
  await w.reload();
  await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  await w.keyboard.press('Meta+4');
  await expect.poll(async () => (await canvasOf(w))?.rigs, { timeout: 20_000 }).toBe(11);
  const swapped = await who();
  expect([swapped[a!], swapped[b!]]).toEqual([first[b!], first[a!]]);
  expect(first[a!]).not.toBe(first[b!]);
});

test('changing beta.cafePlayer recolours the open Café’s player in place', async () => {
  const file = fixture();
  const w = await open(file, 11);
  const map = w.locator('.cafe-map');
  await expect(map).toHaveAttribute('data-player-look', 'male-d|1,2=#4a3024;15,2=#0e7c74');
  await w.evaluate(() => ((document.querySelector('.cafe canvas') as HTMLCanvasElement & { mark?: number }).mark = 7));
  const built = () => w.evaluate(() => (document.querySelector('.cafe canvas') as HTMLCanvasElement & { cafeBuilt: number }).cafeBuilt);
  expect(await built()).toBe(11); // ten agents and you, each dressed once
  const snap = read(file);
  const beta = { ...snap.settings.beta!, cafePlayer: { model: 'female-b', colours: { top: '#A63D5A' }, accessories: [], wheelchair: false } };
  await patchSnapshot(f!.app, { settings: { ...snap.settings, beta } });
  await expect(map).toHaveAttribute('data-player-look', /^female-b\|.*#a63d5a/);
  expect(await w.evaluate(() => (document.querySelector('.cafe canvas') as HTMLCanvasElement & { mark?: number }).mark)).toBe(7); // no remount
  await expect.poll(built).toBe(12); // the player's rig really rebuilt, in the new look: one more rig dressed
  expect((await canvasOf(w))?.rigs).toBe(11); // and swapped for the old one, not added
  await w.waitForTimeout(500);
  expect(await built()).toBe(12); // nobody else was rebuilt
  expect(await renderers(w)).toBe(1);
});

test('Tab order: the map, the line, the table, the room, outside and the noticeboard, then the pills; ten agents take at most 9 stops', async () => {
  const w = await open(fixture(), 11);
  await w.locator('.cafe-map').focus();
  const stops: string[] = [];
  for (let i = 0; i < 9; i++) {
    await w.keyboard.press('Tab');
    stops.push(await w.evaluate(() => {
      const e = document.activeElement as HTMLElement;
      return e.dataset.id ?? e.className;
    }));
  }
  // ruling 17: the map through the noticeboard is 5 stops here (no one at the table), then the pills: Quests and the
  // points pill next to it (T4.8, D1; one stop, tally and level together), Whole café (T3.8), Sounds (T4.2) and the chip
  expect(stops).toEqual(['ml-pipeline', 'web-b8', 'pdf-render', 'note-k-devbox', 'cafe-questbtn', 'cafe-tally', 'cafe-whole', 'cafe-sounds', 'cafe-more']);
  // the arrow keys move within a group (a roving tabindex)
  await w.locator('.cafe-overlay .ch[data-id="ml-pipeline"]').focus();
  await w.keyboard.press('ArrowRight');
  await expect(w.locator('.cafe-overlay .ch[data-id="question-bot"]')).toBeFocused();
  await w.keyboard.press('ArrowDown');
  await expect(w.locator('.cafe-overlay .ch[data-id="docs-91"]')).toBeFocused();
  await w.keyboard.press('ArrowRight'); // the end of the line: it stays
  await expect(w.locator('.cafe-overlay .ch[data-id="docs-91"]')).toBeFocused();
  await w.keyboard.press('ArrowLeft');
  await expect(w.locator('.cafe-overlay .ch[data-id="question-bot"]')).toBeFocused();
  expect(await w.locator('.cafe-overlay .ch[data-state="queued"]').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).tabIndex))).toEqual([-1, 0, -1]);
  // the whole overlay has one Tab stop per group
  expect(await w.locator('.cafe-overlay .ch[tabindex="0"]').count()).toBe(4);
});

test('no WebGL: the overlay and the chip still work', async () => {
  const w = await open(fixture(), 0, ['--disable-gpu', '--disable-software-rasterizer']);
  await expect(w.locator('.cafe-notice')).toHaveText("The café needs 3D graphics, which aren't available right now.");
  await expect.poll(async () => (await chars(w)).length).toBe(10);
  await expect(w.locator('.cafe .cafe-questbtn')).toHaveAttribute('aria-label', 'Quests (4)');
  await w.locator('.cafe .cafe-more').click();
  await w.locator('.cafe .cafe-morelist button[data-open="log-rotate"]').click();
  await expect(w.locator('.main .head .name').first()).toHaveText('log-rotate');
  expect(await renderers(w)).toBe(0);
});

test('DA3 computed styles: a queued mark is 22 px high with an 11 px radius, and a name tag is 11 px in --ink on --win', async () => {
  const w = await open(fixture(), 11);
  const s = await w.evaluate(() => {
    const mk = document.querySelector('.cafe-overlay .ch[data-id="ml-pipeline"] .mk')!, tag = document.querySelector('.cafe-overlay .ch[data-id="ml-pipeline"] .tag')!;
    const probe = document.createElement('i');
    document.querySelector('.cafe-overlay')!.append(probe);
    probe.style.color = 'var(--ink)';
    const ink = getComputedStyle(probe).color;
    probe.style.color = 'var(--win)';
    const win = getComputedStyle(probe).color;
    probe.remove();
    const m = getComputedStyle(mk), t = getComputedStyle(tag);
    return { cls: mk.className, h: m.height, r: m.borderRadius, tagSize: t.fontSize, tagBg: t.backgroundColor, tagInk: t.color, ink, win, anim: m.animationName };
  });
  expect(s).toEqual({ cls: 'mk ask late lead', h: '22px', r: '11px', tagSize: '11px', tagBg: s.ink, tagInk: s.win, ink: s.ink, win: s.win, anim: 'none' }); // T4.9: ml-pipeline is first (lead)
  expect(s.ink).not.toBe(s.win);
  // the class and text per state (DA3)
  const mark = (id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"] .mk`);
  await expect(mark('ml-pipeline')).toHaveText('1!Permission prompt');
  await expect(mark('ingest-4c')).toHaveClass('mk busy');
  await expect(mark('old-3d')).toHaveClass('mk idle');
  await expect(mark('old-3d')).toHaveText('z');
  await expect(mark('pdf-render')).toHaveClass('mk away');
  await expect(mark('pdf-render')).toHaveText('away');
  await expect(mark('web-b8')).toHaveText('offline');
  await expect(mark('api-7a')).toHaveClass('mk thought'); // Ask for status sent, no reply yet
});

test('T4.9: compact line - queued marks show rank+!, kind on hover/focus, full for lead, all in SR', async () => {
  const w = await open(fixture(), 11);
  const mark = (id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"] .mk`);
  const kindSpan = (id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"] .mk .w`);
  const button = (id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);

  // (a) Non-first marks don't visually show kind (sr-only: 1px clipped)
  await expect(kindSpan('question-bot')).toHaveCount(1); // in DOM
  const isSrOnly = async (id: string) => {
    const style = await kindSpan(id).evaluate((el) => {
      const s = window.getComputedStyle(el);
      return { position: s.position, width: s.width, height: s.height };
    });
    return style.position === 'absolute' && style.width === '1px' && style.height === '1px';
  };
  expect(await isSrOnly('question-bot')).toBe(true);
  expect(await isSrOnly('docs-91')).toBe(true);

  // (b) First in line (ml-pipeline, queueIndex 0) DOES show kind (not sr-only)
  expect(await isSrOnly('ml-pipeline')).toBe(false);
  await expect(mark('ml-pipeline')).toHaveClass(/\blead\b/);

  // (c) Hover/focus reveals kind for non-first (no longer sr-only)
  await button('question-bot').hover();
  expect(await isSrOnly('question-bot')).toBe(false); // revealed on hover

  // Move away and check it hides again
  await button('ml-pipeline').hover();
  expect(await isSrOnly('question-bot')).toBe(true); // back to sr-only

  // Focus reveals it
  await button('docs-91').focus();
  expect(await isSrOnly('docs-91')).toBe(false);

  // (d) Screen-reader equivalent (aria-label) contains all kinds
  const name1 = await button('ml-pipeline').getAttribute('aria-label');
  expect(name1).toMatch(/permission prompt/i);
  const name2 = await button('question-bot').getAttribute('aria-label');
  expect(name2).toMatch(/question prompt/i);
  const name3 = await button('docs-91').getAttribute('aria-label');
  expect(name3).toMatch(/blocked on you/i);

  // (e) The guest at the table isn't in the line: its kind shows in full, unhovered (T4.9 compacts the line only)
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space'); // seats ml-pipeline, the first in line
  await expect(w.locator('.cafe .cafe-dlg')).toBeVisible();
  await w.locator('.cafe .cafe-dlg button.bye').click(); // the guest stays seated
  await expect.poll(async () => (await chars(w)).find((c) => c.id === 'ml-pipeline')?.state).toBe('atTable');
  await w.mouse.move(0, 0);
  await expect(mark('ml-pipeline')).not.toHaveClass(/\blead\b/);
  expect(await isSrOnly('ml-pipeline')).toBe(false);
  await expect(kindSpan('ml-pipeline')).toBeVisible();
  expect(await isSrOnly('question-bot')).toBe(false); // now first in line
  expect(await isSrOnly('docs-91')).toBe(true); // still behind it
});

test('D1: the Quests pill is top-left and the chip top-right, each 12 px across and 10 px down', async () => {
  const w = await open(fixture(), 11);
  const r = await w.evaluate(() => {
    const stage = document.querySelector('.cafe-stage')!.getBoundingClientRect();
    const q = document.querySelector('.cafe .cafe-questbtn')!.getBoundingClientRect(), m = document.querySelector('.cafe .cafe-more')!.getBoundingClientRect();
    return { q: [q.left - stage.left, q.top - stage.top], m: [stage.right - m.right, m.top - stage.top] };
  });
  expect(r).toEqual({ q: [12, 10], m: [12, 10] });
  await expect(w.locator('.cafe .cafe-questbtn')).toHaveText('Quests 4Q');
  await expect(w.locator('.cafe .cafe-questbtn')).toHaveAttribute('aria-expanded', 'false');
  // ruling 17: the mute pill's position is T4.2's; the Whole café toggle is T3.8's (D1)
  await expect(w.locator('.cafe .cafe-sounds')).toHaveCount(1);
  const whole = w.locator('.cafe .cafe-whole');
  await expect(whole).toHaveCount(1);
  // the pill works, not just exists: aria-pressed toggles and the camera framing actually flips (follow ⇄ whole zoom)
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  const frame = () => w.evaluate(() => (globalThis as unknown as { cafeScene: { viewFrame(): { w: number } } }).cafeScene.viewFrame().w);
  const follow = await frame();
  await whole.click();
  await expect(whole).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(frame, { timeout: 10_000 }).not.toBeCloseTo(follow, 1); // the whole view is wider than the 78% follow frame
  await whole.click();
  await expect(whole).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(frame, { timeout: 10_000 }).toBeCloseTo(follow, 1); // back to the follow framing
});

test('0 frames when still: an unchanged Snapshot draws nothing and writes nothing under the Café', async () => {
  const file = fixture();
  const w = await open(file, 11);
  await expect.poll(async () => {
    const a = (await canvasOf(w))!.frames;
    await w.waitForTimeout(700);
    return (await canvasOf(w))!.frames - a;
  }, { timeout: 20_000 }).toBe(0);
  const before = (await canvasOf(w))!.frames;
  await w.evaluate(() => {
    const g = globalThis as unknown as { cafeMuts: number };
    g.cafeMuts = 0;
    new MutationObserver((l) => (g.cafeMuts += l.length)).observe(document.querySelector('.hpane.cafe')!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const snap = read(file);
  await patchSnapshot(f!.app, { sessions: snap.sessions, asks: snap.asks, machines: snap.machines, settings: snap.settings });
  await w.waitForTimeout(1500);
  expect(await w.evaluate(() => (globalThis as unknown as { cafeMuts: number }).cafeMuts)).toBe(0);
  expect((await canvasOf(w))!.frames).toBe(before);
  // a real change renders and writes once more: docs-91's ask closes
  await patchSnapshot(f!.app, { asks: snap.asks.filter((a) => a.id !== 'k-docs') });
  await expect.poll(async () => (await canvasOf(w))!.frames).toBeGreaterThan(before);
});

test('leaving disposes everything: every rig, the cache, both renderers and the overlay', async () => {
  const w = await open(fixture(), 11);
  // a portrait, as the dialogue will draw: the portraits' own renderer is live while the Café is
  await w.evaluate(async () => {
    const p = (globalThis as unknown as { cafePortraits: { of(m: object): Promise<HTMLCanvasElement> } }).cafePortraits;
    await p.of({ id: 'rosa', name: 'Rosa', personality: '', voice: '', model: 'female-a', variant: {}, scale: 1 });
  });
  expect(await renderers(w)).toBe(2);
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Home');
  await expect(w.locator('canvas')).toHaveCount(0);
  await expect(w.locator('.cafe-overlay')).toHaveCount(0);
  expect(await renderers(w)).toBe(0);
  expect(await w.evaluate(() => {
    const g = globalThis as unknown as { cafeCache?: unknown; cafePortraits?: unknown };
    return [g.cafeCache === undefined, g.cafePortraits === undefined];
  })).toEqual([true, true]);
});
