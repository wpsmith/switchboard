// Transcript search in the UI (search spec 5.4 to 5.7, Task 12), on FakeCore with tests/fixtures/search-core.json,
// whose `search.transcripts` FakeCore serves through the real TranscriptSearch: "rollout" is only in transcript lines.
// This Mac's lines come at once (a tool call and its output in api-7a, a thinking block in docs-91, a tool call in
// removed old-3d between its items 50 and 51, and api-7a-msg-4's own line, deduplicated away); build-box's (eval-12,
// ingest-4c) come after 800 ms; gpu-box is unreachable, so its line (web-b8) is never searched. "flaky" is in two
// stored eval-12 messages, a This Mac tool call in api-7a and a build-box thinking block in eval-12.
// Tests that act before build-box's batch lands run on a copy whose build-box waits SLOW ms, so a loaded Mac can't
// lose that race; each checks build-box is still searching after it acted.
// MOCK: FakeCore stands in for the real Core, and its runners for the machines' grep streams (see ./app.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect as baseExpect, type Locator, type Page } from '@playwright/test';
import { launchFake, patchSnapshot, fakeCalls, type FakeApp } from './app.js';

// Results stream in after a worker starts: under load that can take longer than the default 5 s
const expect = baseExpect.configure({ timeout: 15_000 });
const SLOW = 3000;

const SEARCH_CORE = path.resolve(import.meta.dirname, '../fixtures/search-core.json');
const P = '/Users/me/.claude/projects/';
const API = `${P}-Users-me-Projects-demo-api/api-7a.jsonl`;
const OLD = `${P}-Users-me-Projects-demo-old/old-3d.jsonl`;
const TOOL_CALL = `local:${API}:12:0`, TOOL_OUTPUT = `local:${API}:13:0`, DEDUPED = `local:${API}:14:0`, OLD_CALL = `local:${OLD}:51:0`;

let app: FakeApp | undefined;
test.beforeEach(async () => {
  app = await launchFake(SEARCH_CORE);
});
test.afterEach(async () => {
  if (app) await app.close();
});

type Fixture = { search: { transcripts: Record<string, { delayMs?: number; exit?: number; stderr?: string }> } };
/** Relaunches on a temp copy of the fixture, changed by `edit`. */
async function relaunch(edit: (f: Fixture) => void): Promise<Page> {
  const f = JSON.parse(fs.readFileSync(SEARCH_CORE, 'utf8')) as Fixture;
  edit(f);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-')), 'search-core.json');
  fs.writeFileSync(file, JSON.stringify(f));
  await app!.close();
  app = await launchFake(file);
  return app.window;
}
const slowBuildBox = () => relaunch((f) => void (f.search.transcripts['build-box'].delayMs = SLOW));
/** A short window, so the results list scrolls. */
const shortWindow = async (w: Page, height: number) =>
  (await app!.app.browserWindow(w)).evaluate((b, h) => b.setContentSize(1000, h), height);

const overlayOf = (w: Page) => w.locator('[role="dialog"][aria-label="Search all sessions"]');
const chip = (box: Locator, label: string) => box.locator('.mchip', { has: box.page().locator('b', { hasText: label }) });
const row = (box: Locator, key: string) => box.locator(`[data-hit="${key}"]`);
const heads = (box: Locator) => box.locator('.rhead .name').allTextContents();
/** A row's y on screen, once it's drawn (a streamed redraw can replace it between finding and measuring). */
const yOf = async (l: Locator): Promise<number> => {
  let y: number | undefined;
  await expect.poll(async () => (y = (await l.boundingBox())?.y)).toBeDefined();
  return y!;
};
/** The same HH:MM the app shows (format.ts hhmm), in the window's locale and time zone. */
const hhmm = (w: Page, ts: number) => w.evaluate((t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), ts);

async function search(w: Page, q: string): Promise<Locator> {
  await w.keyboard.press('Shift+Meta+f');
  const overlay = overlayOf(w);
  await overlay.locator('input[type="text"]').fill(q);
  return overlay;
}

/** ↓ until the row with `key` is selected. */
async function selectRow(w: Page, box: Locator, key: string): Promise<void> {
  const sel = box.locator('[role="option"][aria-selected="true"]');
  const cur = async () => ((await sel.count()) ? sel.getAttribute('data-hit') : null); // the Search view may select nothing
  for (let i = 0; i < 20 && (await cur()) !== key; i++) await w.keyboard.press('ArrowDown');
  await expect(sel).toHaveAttribute('data-hit', key);
}

test('This Mac\'s transcript rows show at once, with "transcript", "tool call" and "line N"; the ticks show', async () => {
  const w = app!.window;
  const overlay = await search(w, 'rollout');
  const call = row(overlay, TOOL_CALL);
  await expect(call).toBeVisible();
  // At once: build-box is still searching
  await expect(chip(overlay, 'build-box')).toHaveClass(/\bbusy\b/);
  await expect(call.locator('.meta')).toContainText('transcript');
  await expect(call.locator('.kind')).toHaveText('transcript');
  await expect(call.locator('.meta')).toContainText('tool call');
  await expect(call.locator('.meta')).toContainText('line 12');
  await expect(call.locator('.snip mark')).toHaveText('rollout');
  await expect(row(overlay, `local:${P}-Users-me-Projects-demo-docs/docs-91.jsonl:5:0`).locator('.meta')).toContainText('thinking');
  // api-7a-msg-4 is stored: its transcript line is no second row; tool output is off by default
  await expect(row(overlay, DEDUPED)).toHaveCount(0);
  await expect(row(overlay, TOOL_OUTPUT)).toHaveCount(0);
  await expect(overlay.locator('.pfoot')).toContainText('Messages and transcripts');

  const tx = overlay.locator('input[data-filter="transcripts"]'), tool = overlay.locator('input[data-filter="toolOutput"]');
  await expect(tx).toBeChecked();
  await expect(tool).not.toBeChecked();
  await expect(tool).toBeEnabled();
  await expect(overlay.locator('label.tog', { has: w.locator('input[data-filter="transcripts"]') })).toHaveAttribute('title', 'Tool calls, thinking and history from the transcript files');
  await expect(overlay.locator('label.tog', { has: w.locator('input[data-filter="toolOutput"]') })).toHaveAttribute('title', 'Tool output lines (test failures, logs) from the transcripts. Off by default.');
  // Transcripts off: no transcript rows, and Tool output can't be ticked
  await tx.uncheck();
  await expect(tool).toBeDisabled();
  await expect(overlay.locator('.rrow.tx')).toHaveCount(0);
  await expect(overlay.locator('.none')).toContainText('No matches for “rollout”');
  await tx.check();
  await expect(call).toBeVisible();
});

test('Tool output on adds the tool-output rows', async () => {
  const w = app!.window;
  const overlay = await search(w, 'rollout');
  await expect(row(overlay, TOOL_CALL)).toBeVisible();
  await overlay.locator('input[data-filter="toolOutput"]').check();
  const out = row(overlay, TOOL_OUTPUT);
  await expect(out.locator('.meta')).toContainText('tool output');
  await expect(out.locator('.meta')).toContainText('line 13');
  await expect(row(overlay, TOOL_CALL)).toBeVisible();
});

test("build-box's chip shows searching, then its hits join without moving the selected row", async () => {
  const w = await slowBuildBox();
  const overlay = await search(w, 'rollout');
  const build = chip(overlay, 'build-box');
  await expect.poll(() => heads(overlay)).toEqual(['docs-91', 'api-7a']);
  await expect(build).toHaveText('build-box searching 0%');
  await expect(build.locator('.spin')).toBeAttached();
  await expect(chip(overlay, 'This Mac')).toHaveText('This Mac 2');
  await w.keyboard.press('ArrowDown');
  const sel = overlay.locator('[role="option"][aria-selected="true"]');
  const key = await sel.getAttribute('data-hit');
  expect(key).toBe(`local:${P}-Users-me-Projects-demo-docs/docs-91.jsonl:5:0`);
  const y = await yOf(sel);
  await expect(build).toHaveClass(/\bbusy\b/); // selected before build-box's batch landed

  await expect(build).toHaveText('build-box 2');
  // Newer, so they'd rank first; with a row selected they go below its group
  await expect.poll(() => heads(overlay)).toEqual(['docs-91', 'ingest-4c', 'eval-12', 'api-7a']);
  await expect(sel).toHaveAttribute('data-hit', key!);
  expect(await yOf(sel)).toBe(y);
  await expect(row(overlay, `build-box:/home/me/.claude/projects/-Users-me-Projects-demo-eval/eval-12.jsonl:7:0`).locator('.meta')).toContainText('line 7');
});

test("the sidebar's preview keeps its row, key and place, as build-box's hits stream in", async () => {
  const w = await slowBuildBox();
  const field = w.getByRole('combobox', { name: 'Search all sessions in the sidebar' });
  await field.fill('rollout');
  const list = w.locator('#side-list');
  const build = chip(list, 'build-box');
  await expect(build).toHaveText('build-box searching 0%');
  const sel = list.locator('[role="option"][aria-selected="true"]');
  await expect(sel).toHaveAttribute('data-hit', /docs-91\.jsonl:5:0$/); // the best match previews
  const key = await sel.getAttribute('data-hit'), y = await yOf(sel);
  await expect(build).toHaveClass(/\bbusy\b/);
  await expect(build).toHaveText('build-box 2');
  await expect(list.locator('.rhead .name', { hasText: 'ingest-4c' })).toBeVisible();
  await expect(sel).toHaveAttribute('data-hit', key!);
  expect(await yOf(sel)).toBe(y);
  await expect(w.locator('.main .head .name')).toHaveText('docs-91'); // still previewing the same match
});

test('gpu-box is offline: its chip says so, its transcripts never show, and the no-match line names it', async () => {
  const w = await slowBuildBox();
  const overlay = await search(w, 'rollout');
  const gpu = chip(overlay, 'gpu-box');
  await expect(gpu).toHaveText('gpu-box offline · stored messages only · 0');
  await expect(gpu).toHaveAttribute('title', `Offline: its transcripts were not searched. Its stored messages, up to ${await hhmm(w, 1700080200000)}, were.`);
  await expect(chip(overlay, 'build-box')).toHaveText('build-box 2');
  expect(await heads(overlay)).not.toContain('web-b8');

  await overlay.locator('input[type="text"]').fill('zebrafish');
  // While build-box still searches, only its progress: no "No matches" yet
  await expect(chip(overlay, 'build-box')).toHaveText('build-box searching 0%');
  expect(await overlay.locator('.none').count()).toBe(0);
  await expect(chip(overlay, 'build-box')).toHaveClass(/\bbusy\b/);
  await expect(overlay.locator('.none b').first()).toHaveText('No matches for “zebrafish”');
  await expect(overlay.locator('.none p', { hasText: 'offline' })).toHaveText("gpu-box is offline, so its transcripts weren't searched.");
});

test('opening a transcript hit shows its card inline at its time, marked and current; Esc removes it', async () => {
  const w = app!.window;
  const overlay = await search(w, 'rollout');
  await expect(row(overlay, TOOL_CALL)).toBeVisible();
  await overlay.locator('input[type="text"]').focus();
  await selectRow(w, overlay, TOOL_CALL);
  await w.keyboard.press('Enter');
  await expect(overlay).toHaveCount(0);

  const card = w.locator('.msgs .txcard');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.src')).toHaveText(`From the transcript · tool call · api-7a.jsonl:12 · ${await hhmm(w, 1700000250000)}`);
  await expect(card.locator('mark.hit')).toHaveText('rollout');
  await expect(card).toContainText('kubectl rollout status');
  await expect(card).toBeInViewport();
  const m = w.locator('.msgs > .m.tx');
  await expect(m).toHaveClass(/\bhit-cur\b/);
  // Between the items before and after its time
  expect(await m.evaluate((el) => [el.previousElementSibling?.id, el.nextElementSibling?.id])).toEqual(['msg-api-7a-msg-2', 'msg-api-7a-msg-3']);
  await expect(w.getByRole('search', { name: 'Matches in this session' })).toContainText('1 of 1 in api-7a');

  await w.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(w.getByRole('search', { name: 'Matches in this session' })).toHaveCount(0);
  await expect(w.locator('#msg-api-7a-msg-3')).toBeAttached();
});

test("an old transcript hit pages the thread back to its time, in a removed session that's tagged", async () => {
  const w = app!.window;
  const overlay = await search(w, 'rollout');
  await overlay.locator('input[data-filter="removed"]').check();
  // old-3d has only transcript hits: still tagged Removed
  const head = overlay.locator('.rhead', { hasText: 'old-3d' });
  await expect(head.locator('.tag.rm')).toHaveText('Removed');
  await overlay.locator('input[type="text"]').focus();
  await selectRow(w, overlay, OLD_CALL);
  await w.keyboard.press('Enter');

  const card = w.locator('.msgs .txcard');
  await expect(card).toBeInViewport();
  await expect(card.locator('.src')).toHaveText(`From the transcript · tool call · old-3d.jsonl:51 · ${await hhmm(w, 1700100150500)}`);
  await expect(card.locator('mark.hit')).toHaveText('rollout');
  const m = w.locator('.msgs > .m.tx');
  expect(await m.evaluate((el) => [el.previousElementSibling?.id, el.nextElementSibling?.id])).toEqual(['msg-old-3d-msg-50', 'msg-old-3d-msg-51']);
  await expect(w.locator('#msg-old-3d-msg-1')).toBeAttached(); // paged back from the newest page
  await expect(card).toBeInViewport();
});

test("a failed machine's chip: transcripts failed, with ssh's first stderr line as its title", async () => {
  const w = await relaunch((f) => Object.assign(f.search.transcripts['build-box'], { exit: 255, stderr: 'ssh: connect to host build-box port 22: Connection refused\nmore detail' }));
  const overlay = await search(w, 'rollout');
  const build = chip(overlay, 'build-box');
  await expect(build).toHaveText('build-box transcripts failed · 2'); // the hits it sent before failing still count
  await expect(build).toHaveAttribute('title', 'ssh: connect to host build-box port 22: Connection refused');
  await expect(overlay.locator('.rhead .name', { hasText: 'eval-12' })).toBeVisible();
});

/** Selects api-7a's "flaky" tool call, below eval-12's two stored hits, and returns its y; the list scrolls. */
async function selectBelowHeld(w: Page, box: Locator, list: Locator): Promise<number> {
  const call = `local:${API}:15:0`;
  await expect.poll(() => heads(box)).toEqual(['eval-12', 'api-7a']);
  await expect(box.locator('.rrow[data-hit^="eval-12"]')).toHaveCount(2);
  await selectRow(w, box, call);
  expect(await list.evaluate((l) => l.scrollHeight > l.clientHeight)).toBe(true); // keepPlace has to scroll
  await expect(chip(box, 'build-box')).toHaveClass(/\bbusy\b/);
  return await yOf(row(box, call));
}

test('a group above the selection gains a row: the overlay scrolls so the selected row stays put', async () => {
  const w = await slowBuildBox();
  await shortWindow(w, 380);
  const overlay = await search(w, 'flaky');
  const list = overlay.locator('.pal-list');
  const y = await selectBelowHeld(w, overlay, list);
  await expect(chip(overlay, 'build-box')).toHaveText('build-box 3');
  // eval-12 is held: its new hit shows after its rows, above the selection
  await expect(overlay.locator('.rrow[data-hit^="eval-12"], .rrow[data-hit^="build-box"]')).toHaveCount(3);
  await expect(overlay.locator('[role="option"][aria-selected="true"]')).toHaveAttribute('data-hit', `local:${API}:15:0`);
  expect(await yOf(row(overlay, `local:${API}:15:0`))).toBeCloseTo(y, 0); // scrollTop snaps to device pixels
});

test('a group above the selection gains a row: the Search view scrolls so the selected row stays put', async () => {
  const w = await slowBuildBox();
  await shortWindow(w, 330);
  await w.keyboard.press('Shift+Meta+f');
  await overlayOf(w).locator('input[type="text"]').fill('flaky');
  await w.keyboard.press('Meta+Enter');
  const view = w.locator('.sview');
  await expect(view).toBeVisible();
  const list = view.locator('.sres');
  const y = await selectBelowHeld(w, view, list);
  await expect(chip(view, 'build-box')).toHaveText('build-box 3');
  await expect(view.locator('.rrow[data-hit^="eval-12"], .rrow[data-hit^="build-box"]')).toHaveCount(3);
  await expect(view.locator('[role="option"][aria-selected="true"]')).toHaveAttribute('data-hit', `local:${API}:15:0`);
  expect(await yOf(row(view, `local:${API}:15:0`))).toBeCloseTo(y, 0);
});

test("streamed results don't scroll the list back to the selection", async () => {
  const w = await slowBuildBox();
  await shortWindow(w, 300);
  const overlay = await search(w, 'flaky');
  const list = overlay.locator('.pal-list');
  await expect.poll(() => heads(overlay)).toEqual(['eval-12', 'api-7a']);
  await w.keyboard.press('ArrowDown'); // eval-12's first hit, at the top
  const selected = overlay.locator('[role="option"][aria-selected="true"]');
  await list.evaluate((l) => (l.scrollTop = l.scrollHeight));
  await expect(selected).not.toBeInViewport(); // scrolled away from it
  const top = await list.evaluate((l) => l.scrollTop);
  await expect(chip(overlay, 'build-box')).toHaveClass(/\bbusy\b/);
  await expect(chip(overlay, 'build-box')).toHaveText('build-box 3');
  expect(await list.evaluate((l) => l.scrollTop)).toBe(top);
  await expect(selected).not.toBeInViewport();
});

test('focus stays on the same Restore button when a group lands above it', async () => {
  const w = await slowBuildBox();
  // docs-91 and eval-12 in the Trash: build-box's eval-12 group, with its own Restore, lands above docs-91's
  const now = Date.now();
  await patchSnapshot(app!.app, { sessions: (await w.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<{ sessions: { id: string }[] }> } }).inbox.getSnapshot())).sessions.map((s) => (['docs-91', 'eval-12'].includes(s.id) ? { ...s, trashedAt: now } : s)) as never });
  await expect(w.locator('.side .swipe .item', { hasText: 'docs-91' })).toHaveCount(0); // the window has the Trash
  const overlay = await search(w, 'rollout');
  await overlay.locator('input[data-filter="removed"]').check();
  const restore = overlay.locator('button[data-restore="docs-91"]');
  await expect(restore).toBeVisible();
  await restore.focus();
  await expect(chip(overlay, 'build-box')).toHaveClass(/\bbusy\b/);
  await expect(chip(overlay, 'build-box')).toHaveText('build-box 2');
  await expect(overlay.locator('button[data-restore="eval-12"]')).toBeVisible();
  // eval-12's Restore now comes before docs-91's
  expect(await overlay.locator('button[data-restore]').evaluateAll((b) => b.map((x) => (x as HTMLElement).dataset.restore))).toEqual(['old-3d', 'eval-12', 'docs-91']);
  await expect(restore).toBeFocused();
});

const searchIds = async (w: Page, method: 'search' | 'cancelSearch') => (await fakeCalls(w)).filter((c) => c.method === method).map((c) => c.args[0] as number);
const sideField = (w: Page) => w.locator('.side-search').getByRole('combobox');

test('⇧⌘F then Esc over a sidebar search leaves it running: build-box\'s hits still reach the sidebar', async () => {
  const w = await slowBuildBox();
  const list = w.locator('#side-list');
  await sideField(w).focus();
  await w.keyboard.type('rollout');
  await expect(chip(list, 'build-box')).toHaveClass(/\bbusy\b/);
  const id = (await searchIds(w, 'search')).at(-1)!;
  await w.keyboard.press('Shift+Meta+f');
  await expect(overlayOf(w).locator('input[type="text"]')).toHaveValue('rollout');
  await w.keyboard.press('Escape');
  await expect(overlayOf(w)).toHaveCount(0);
  await expect(chip(list, 'build-box')).toHaveClass(/\bbusy\b/); // acted before build-box's batch
  await expect(chip(list, 'build-box')).not.toHaveClass(/\bbusy\b/);
  await expect.poll(() => heads(list)).toEqual(expect.arrayContaining(['eval-12', 'ingest-4c']));
  expect(await searchIds(w, 'cancelSearch')).not.toContain(id);
});

test('Esc in the sidebar while it previews over the Search view: the view comes back with its search finishing', async () => {
  const w = await slowBuildBox();
  await search(w, 'flaky');
  await w.keyboard.press('Meta+Enter');
  const view = w.locator('.main .sview');
  await expect(view).toBeVisible();
  await sideField(w).focus();
  await w.keyboard.type('rollout');
  await expect(w.locator('.main .findbar .pill')).toHaveText('Preview · Enter to open');
  await w.keyboard.press('Escape');
  await expect(view).toBeVisible();
  await expect(view.locator('input[role="combobox"]')).toHaveValue('rollout');
  await expect(chip(view, 'build-box')).toHaveClass(/\bbusy\b/); // acted before build-box's batch
  await expect(chip(view, 'build-box')).not.toHaveClass(/\bbusy\b/);
  await expect.poll(() => heads(view)).toEqual(expect.arrayContaining(['eval-12', 'ingest-4c']));
});

test('Esc in ⌘P\'s % mode stops its search', async () => {
  const w = await slowBuildBox();
  await w.keyboard.press('Meta+p');
  const pal = w.locator('[role="dialog"][aria-label="Command palette"]');
  await pal.locator('input').fill('% rollout');
  await expect(pal.locator('[role="option"]').first()).toBeVisible();
  const id = (await searchIds(w, 'search')).at(-1)!;
  await w.keyboard.press('Escape');
  await expect(pal).toHaveCount(0);
  await expect.poll(() => searchIds(w, 'cancelSearch')).toContain(id);
});

test('an offline machine with no stored messages: its chip\'s title gives no time', async () => {
  const w = app!.window;
  const snap = await w.evaluate(() => (window as unknown as { inbox: { getSnapshot(): Promise<{ machines: unknown[] }> } }).inbox.getSnapshot());
  await patchSnapshot(app!.app, { machines: [...snap.machines, { id: 'spare-box', label: 'spare-box', state: 'unreachable', since: 0, enabled: true }] as never });
  const overlay = await search(w, 'rollout');
  await expect(chip(overlay, 'spare-box')).toHaveAttribute('title', 'Offline: its transcripts were not searched. Its stored messages were.');
  await expect(chip(overlay, 'gpu-box')).toHaveAttribute('title', /up to \d\d:\d\d, were\.$/);
});
