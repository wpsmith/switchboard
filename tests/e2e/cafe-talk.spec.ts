// Talking (plan Task T2.8, spec 5.2, 5.3, 5.10, 5.11, 6.3 A4): the dialogue box on needCard, the quest log with Home's
// sort toggle, calling a guest and the guest swap, the chips' lists, and what happens when an ask or agent goes.
// MOCK: FakeCore. No Testcontainers: the Café has no external dependency.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fakeCalls, launchFake, patchSnapshot, type FakeApp } from './app';
import { cafeSnapshot, chars } from './cafe-fixture';
import { ago } from '../../src/renderer/format';
import type { Ask, Session, Snapshot } from '../../src/shared/types';
import type { CafeTheme } from '../../src/renderer/cafe/theme';

type Fixture = Snapshot & { threads: Record<string, unknown>; closeOnAnswer?: boolean };
const MIN = 60_000;
const THEME = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../src/renderer/cafe/themes/corner-cafe/theme.json'), 'utf8')) as CafeTheme;
const PRIYA = THEME.cast.regulars.find((r) => r.name === 'Priya')!;
const BYE = THEME.copy.bye;

/** The TEN fixture, edited before launch; answers close their asks, as Core's do. */
function fixture(edit: (s: Fixture) => void = () => {}): string {
  const file = cafeSnapshot(), snap = JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;
  snap.closeOnAnswer = true;
  edit(snap);
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}
const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Fixture;

const canvasOf = (w: Page) => w.evaluate(() => {
  const c = document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeFrames: number; cafeRigs: number }) | null;
  return c ? { frames: c.cafeFrames, rigs: c.cafeRigs } : null;
});
/** Waits for the scene to go idle: no walk (incl. the player's walk home) in flight, so the next talk starts clean (T3.8). */
const settle = (w: Page) => expect.poll(() => w.evaluate(() => (document.querySelector('.cafe canvas') as (HTMLCanvasElement & { cafeSettled?: boolean }) | null)?.cafeSettled ?? true), { timeout: 15_000 }).toBe(true);

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** Opens the Café on `file` and waits for `rigs` characters (0: no WebGL, wait for the overlay). `clock`: Playwright's. */
async function open(file: string, o: { rigs?: number; args?: string[]; clock?: boolean } = {}): Promise<Page> {
  f = await launchFake(file, o.args ?? []);
  const w = f.window;
  if (o.clock) {
    await w.clock.install();
    await w.reload();
    await w.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  }
  await w.keyboard.press('Meta+4');
  await w.locator('.cafe-map').waitFor();
  if (o.rigs ?? 11) await expect.poll(async () => (await canvasOf(w))?.rigs, { timeout: 20_000 }).toBe(o.rigs ?? 11);
  else await expect.poll(async () => (await chars(w)).length, { timeout: 20_000 }).toBe(10);
  return w;
}
const dlg = (w: Page) => w.locator('.cafe .cafe-dlg');
const ch = (w: Page, id: string) => w.locator(`.cafe-overlay .ch[data-id="${id}"]`);
const at = async (w: Page, id: string) => {
  const c = (await chars(w)).find((x) => x.id === id);
  return c && `${c.state} ${c.cell}`;
};
/** The box's choices, in order: the card's actions (the to-do icon hidden), then Bye. */
const choices = (w: Page) => dlg(w).locator('.body .acts button:not(.tdbtn), .body .held button, button.bye').evaluateAll((bs) =>
  bs.map((b) => `${(b as HTMLElement).dataset.n}. ${b.textContent!.trim()}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`));
/** Talks to `id` with Enter on its overlay button (A4). */
async function talkTo(w: Page, id: string): Promise<void> {
  await ch(w, id).focus();
  await w.keyboard.press('Enter');
  await expect(dlg(w)).toBeVisible();
}
async function spaceOnMap(w: Page): Promise<void> {
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space');
}
async function skipTyping(w: Page): Promise<void> {
  if (await w.locator('.cafe-dlg .caret').count()) {
    await w.keyboard.press('Tab');
  }
  await expect(w.locator('.cafe-dlg .caret')).toHaveCount(0);
}

test('Space on the map seats the first in line and opens the box', async () => {
  const w = await open(fixture());
  await expect.poll(() => at(w, 'ml-pipeline')).toBe('queued 5,12');
  await spaceOnMap(w);
  await expect.poll(() => at(w, 'ml-pipeline')).toBe('atTable 6,13'); // myTable.guest, next to you
  await expect(dlg(w)).toBeVisible();
  await skipTyping(w);
  await expect(dlg(w)).toHaveAttribute('role', 'region');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with ml-pipeline');
  await expect(dlg(w).locator('.plate h2')).toHaveText('Priya');
  await expect(dlg(w).locator('.plate .nm')).toHaveText('ml-pipeline');
  await expect(dlg(w).locator('.plate .mlabel')).toHaveText('This Mac');
  await expect(dlg(w).locator('.plate .cafe-voice')).toBeHidden();
  await expect(dlg(w).locator('.body .fc .kind')).toContainText('Permission prompt');
  await expect(dlg(w).locator('.body .fc .q')).toHaveText('Run npm install in /Users/me/Projects/demo/ml-pipeline?');
  expect(await choices(w)).toEqual(['1. Yes', '2. No', '3. Open thread', '4. Mark handled', `5. ${BYE}`]);
  await expect(dlg(w).getByRole('button', { name: 'Yes', exact: true })).toBeFocused(); // the first choice
  // the rest of the line stepped up, and the sign counts it
  await expect.poll(() => at(w, 'question-bot')).toBe('queued 5,12');
  await expect(w.locator('.cafe-sign .n')).toHaveText('2');
  // ↑ and ↓ move between the choices (a roving tabindex)
  await w.keyboard.press('ArrowDown');
  await expect(dlg(w).getByRole('button', { name: 'No', exact: true })).toBeFocused();
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.press('ArrowDown'); // the last: it stays
  await expect(dlg(w).locator('button.bye')).toBeFocused();
  await w.keyboard.press('ArrowUp');
  await expect(dlg(w).getByRole('button', { name: 'Mark handled' })).toBeFocused();
  expect(await dlg(w).locator('.body .acts button:not(.tdbtn), button.bye').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).tabIndex))).toEqual([-1, -1, -1, 0, -1]);
  // Bye closes the box, sends nothing, and the guest stays seated
  await dlg(w).locator('button.bye').click();
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
  expect(await at(w, 'ml-pipeline')).toBe('atTable 6,13');
  expect((await fakeCalls(w)).filter((c) => ['answerOption', 'send', 'markHandled'].includes(c.method))).toEqual([]);
  // Enter on the guest's button reopens its dialogue
  await talkTo(w, 'ml-pipeline');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with ml-pipeline');
});

for (const [what, i, edit] of [
  ['a text ask', 0, (a: Ask) => Object.assign(a, { kind: 'text', blocked: false, options: ['Go ahead'] })],
  ['a blocked permission prompt', 1, () => {}],
  ['a failure', 2, (a: Ask) => Object.assign(a, { kind: 'failure', blocked: false, options: [], context: 'npm ERR! code E404' })]
] as const) {
  test(`the opening line for ${what} is the regular’s samples[${i}], titled with its voice`, async () => {
    const w = await open(fixture((s) => edit(s.asks.find((a) => a.id === 'k-ml')!)));
    await talkTo(w, 'ml-pipeline');
    const voice = dlg(w).locator('.voice');
    await expect(voice).toHaveText(`“${PRIYA.samples![i]}”`);
    await expect(voice).toHaveAttribute('title', PRIYA.voice);
    await expect(voice).toHaveAttribute('aria-hidden', 'true');
  });
}

test('an agent with no open ask: its activity, Ask for status, Open thread and Bye; its voice line is role · personality', async () => {
  const w = await open(fixture());
  await talkTo(w, 'eval-12');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with eval-12');
  await skipTyping(w);
  await expect(dlg(w).locator('.body .say')).toHaveText('Running tests');
  expect(await choices(w)).toEqual(['1. Ask for status', '2. Open thread', `3. ${BYE}`]);
  const name = (await dlg(w).locator('.plate h2').textContent())!, member = THEME.cast.regulars.find((r) => r.name === name);
  if (member) await expect(dlg(w).locator('.voice')).toHaveText(`${member.role} · ${member.personality}`);
  else await expect(dlg(w).locator('.voice')).toHaveText(/\S/); // a patron: its personality (quirk)
  await dlg(w).getByRole('button', { name: 'Ask for status' }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'askStatus').map((c) => c.args[0])).toEqual(['eval-12']);
});

test('the noticeboard’s note opens the machine ask: Sign in to AWS, I’ve signed in, Mark handled and Bye', async () => {
  const w = await open(fixture());
  await talkTo(w, 'note-k-devbox');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with devbox');
  await skipTyping(w);
  await expect(dlg(w).locator('.plate h2')).toHaveText('devbox');
  expect(await choices(w)).toEqual(['1. Sign in to AWS', "2. I've signed in", '3. Mark handled', `4. ${BYE}`]);
  await dlg(w).getByRole('button', { name: "I've signed in" }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'checkMachine').map((c) => c.args)).toEqual([['devbox']]);
});

test('picking option 1 makes FakeCore record answerOption', async () => {
  const w = await open(fixture());
  await talkTo(w, 'question-bot'); // second in line: the box opens where it stands, and it stays in line
  await skipTyping(w);
  expect(await at(w, 'question-bot')).toBe('queued 5,11');
  expect(await choices(w)).toEqual(['1. 1. Dataset A', '2. 2. Dataset B', '3. 3. Dataset C', '4. Open thread', '5. Mark handled', `6. ${BYE}`]);
  await w.keyboard.press('1');
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-question', 0]]);
  // answered (FakeCore closes it): the box closes and focus is back on the map
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
});

test('patching the ask closed closes the box and returns focus to the map', async () => {
  const file = fixture();
  const w = await open(file);
  await spaceOnMap(w);
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with ml-pipeline');
  await patchSnapshot(f!.app, { asks: read(file).asks.map((a) => (a.id === 'k-ml' ? { ...a, state: 'answered', closedAt: Date.now() } : a)) });
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
  await expect.poll(() => at(w, 'ml-pipeline')).toBe('resting 15,5'); // a counter seat, as an idle agent; the guest seat is free
  expect(await at(w, 'question-bot')).toBe('queued 5,12'); // the next in line steps up, but isn't seated until called
});

test('Reply…, typing (arrows and WASD included), Enter-to-send, Mark handled and Escape all work', async () => {
  const w = await open(fixture());
  await talkTo(w, 'docs-91');
  await skipTyping(w);
  // phase 2 hardcoded 5,13 (the player never moved); T3.8 walks it up beside docs-91 (5.10), so capture the arrival cell
  const beside = await w.locator('.cafe-map').getAttribute('data-player-cell');
  expect(await choices(w)).toEqual(['1. Commit now', '2. Wait', '3. Reply…', '4. Open thread', '5. Mark handled', `6. ${BYE}`]);
  await dlg(w).getByRole('button', { name: 'Reply…' }).click();
  const box = dlg(w).locator('textarea[data-for="k-docs"]');
  await expect(box).toBeFocused();
  await w.keyboard.type('wasd');
  await w.keyboard.press('ArrowLeft');
  await w.keyboard.press('ArrowRight');
  await w.keyboard.type(' ok');
  await w.keyboard.press('ArrowUp');
  await w.keyboard.press('ArrowDown');
  await w.keyboard.type('!');
  await expect(box).toHaveValue('wasd ok!');
  await expect(box).toBeFocused(); // the arrows moved the caret, not the choices
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', beside!); // typing in Reply never moves the player
  await w.keyboard.press('Enter');
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'send').map((c) => c.args)).toEqual([['docs-91', 'wasd ok!', 'k-docs']]);
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
  await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13'); // the walk home from docs-91 finished
  // Mark handled: Space from the seat calls the first in line, nothing sent, the box closes
  await spaceOnMap(w);
  await skipTyping(w);
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with ml-pipeline');
  await dlg(w).getByRole('button', { name: 'Mark handled' }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'markHandled').map((c) => c.args)).toEqual([['k-ml']]);
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
  // Escape closes it, with nothing sent; question-bot was first in line, so Enter on it called it, and it stays seated
  await talkTo(w, 'question-bot');
  await skipTyping(w);
  await w.keyboard.press('Escape');
  await expect(dlg(w)).toBeHidden();
  await expect(w.locator('.cafe-map')).toBeFocused();
  expect(await at(w, 'question-bot')).toBe('atTable 6,13');
  expect((await fakeCalls(w)).filter((c) => c.method === 'answerOption')).toEqual([]);
});

test('the guest swap: Space on the new first in line sends the guest back to its place and seats the new one', async () => {
  const w = await open(fixture());
  await spaceOnMap(w);
  await skipTyping(w);
  await expect.poll(() => at(w, 'ml-pipeline')).toBe('atTable 6,13');
  await w.keyboard.press('Escape'); // a guest stays seated after Escape
  await expect(dlg(w)).toBeHidden();
  expect(await at(w, 'ml-pipeline')).toBe('atTable 6,13');
  expect(await at(w, 'question-bot')).toBe('queued 5,12');
  await w.keyboard.press('Space'); // focus is back on the map
  await skipTyping(w);
  await expect.poll(() => at(w, 'question-bot')).toBe('atTable 6,13');
  expect(await at(w, 'ml-pipeline')).toBe('queued 5,12'); // back to its place: its order unchanged
  expect(await at(w, 'docs-91')).toBe('queued 5,11');
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with question-bot');
});

test('Q opens the quest log in Home’s order; choosing a quest opens its dialogue', async () => {
  const w = await open(fixture());
  // Home's Needs you, for comparison
  await w.keyboard.press('Meta+1');
  await w.locator('.feed article.fc[data-card]').first().waitFor();
  const home = await w.locator('.feed article.fc[data-card]').evaluateAll((as) => as.map((a) => (a as HTMLElement).dataset.card));
  await w.keyboard.press('Meta+4');
  await expect.poll(async () => (await canvasOf(w))?.rigs, { timeout: 20_000 }).toBe(11);
  const log = w.getByRole('complementary', { name: 'Quests' });
  await expect(log).toBeHidden();
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await expect(log).toBeVisible();
  await expect(w.locator('.cafe .cafe-questbtn')).toHaveAttribute('aria-expanded', 'true');
  const rows = () => log.locator('[data-quest]').evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.quest));
  expect(await rows()).toEqual(home);
  expect(home).toEqual(['k-devbox', 'k-ml', 'k-question', 'k-docs']);
  await expect(log.locator('[data-quest]').first()).toBeFocused();
  await expect(log.locator('[data-quest="k-ml"]')).toContainText('ml-pipeline');
  await expect(log.locator('[data-quest="k-ml"]')).toContainText('Priya');
  await expect(log.locator('[data-quest="k-ml"] .k')).toHaveText('Blocked · Permission prompt: Run npm install in /Users/me/Projects/demo/ml-pipeline?');
  // Home's own toggle, in the log's header: by Newest reorders the log in place
  await log.getByRole('button', { name: 'by Newest' }).click();
  await expect.poll(rows).toEqual(['k-docs', 'k-question', 'k-ml', 'k-devbox']);
  await expect(log.getByRole('button', { name: 'by Newest' })).toHaveAttribute('aria-pressed', 'true');
  // Escape closes it
  await log.locator('[data-quest]').first().focus();
  await w.keyboard.press('Escape');
  await expect(log).toBeHidden();
  await expect(w.locator('.cafe .cafe-questbtn')).toHaveAttribute('aria-expanded', 'false');
  // the Quests pill opens it; choosing a quest closes it and opens that agent's dialogue
  await w.locator('.cafe .cafe-questbtn').click();
  await log.locator('[data-quest="k-docs"]').click();
  await expect(log).toBeHidden();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91');
  expect(await at(w, 'docs-91')).toBe('queued 5,12'); // newest first now; it stays in line
  // the machine's quest opens the note's dialogue
  await w.locator('.cafe .cafe-questbtn').click();
  await log.locator('[data-quest="k-devbox"]').click();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with devbox');
});

test('a draft survives a Snapshot while the box is open', async () => {
  const file = fixture();
  const w = await open(file);
  await talkTo(w, 'docs-91');
  await skipTyping(w);
  await dlg(w).getByRole('button', { name: 'Reply…' }).click();
  const box = dlg(w).locator('textarea[data-for="k-docs"]');
  await w.keyboard.type('half a thought');
  await box.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(5, 6));
  // the card is rewritten: its agent was renamed
  const snap = read(file);
  await patchSnapshot(f!.app, { sessions: snap.sessions.map((s) => (s.id === 'docs-91' ? { ...s, name: 'docs-92' } : s)) });
  await expect(dlg(w).locator('.plate .nm')).toHaveText('docs-92');
  await expect(box).toHaveAttribute('placeholder', /^Reply to docs-92\./);
  await expect(box).toHaveValue('half a thought');
  await expect(box).toBeFocused();
  expect(await box.evaluate((t: HTMLTextAreaElement) => [t.selectionStart, t.selectionEnd])).toEqual([5, 6]);
});

for (const how of ['removed', 'ended'] as const) {
  test(`the agent ${how} while talking closes the box with focus on the map (Review Focus 4)`, async () => {
    const file = fixture();
    const w = await open(file);
    await talkTo(w, 'docs-91');
    await dlg(w).getByRole('button', { name: 'Open thread' }).focus();
    const snap = read(file);
    const sessions = how === 'removed' ? snap.sessions.filter((s) => s.id !== 'docs-91') : snap.sessions.map((s): Session => (s.id === 'docs-91' ? { ...s, status: 'ended' } : s));
    await patchSnapshot(f!.app, { sessions });
    await expect(dlg(w)).toBeHidden();
    await expect(w.locator('.cafe-map')).toBeFocused();
    await expect(w.locator('.cafe-map')).toHaveAttribute('data-player-cell', '5,13'); // the player is home
    expect((await fakeCalls(w)).filter((c) => ['answerOption', 'send', 'markHandled'].includes(c.method))).toEqual([]);
  });
}

test('its machine going offline disables the choices in place, with cantReply’s reason', async () => {
  const file = fixture();
  const w = await open(file);
  await spaceOnMap(w);
  await expect(dlg(w).getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
  const snap = read(file);
  await patchSnapshot(f!.app, { machines: snap.machines.map((m) => (m.id === 'local' ? { ...m, state: 'unreachable' } : m)) });
  await expect(dlg(w).locator('.body div.off')).toHaveText('This Mac is unreachable');
  await expect(dlg(w)).toBeVisible();
  expect(await choices(w)).toEqual(['1. Yes (off)', '2. No (off)', '3. Open thread', '4. Mark handled', `5. ${BYE}`]);
  await expect(dlg(w).getByRole('button', { name: 'Open thread' })).toBeFocused(); // the first choice still on
});

test('the clock tick (R19, Option B): with a bubble and the quest log open, 30 s later cafeFrames is unchanged and a MutationObserver sees only text changes inside [data-since]; with the dialogue open too, its card isn’t rewritten; with none open, none', async () => {
  const w = await open(fixture(), { clock: true });
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await ch(w, 'ml-pipeline').focus(); // its bubble opens
  await expect(ch(w, 'ml-pipeline').locator('.bubble')).toBeVisible();
  await expect(ch(w, 'ml-pipeline').locator('.bubble')).toContainText('Permission prompt');
  await expect(w.getByRole('complementary', { name: 'Quests' })).toBeVisible();
  const watch = () => w.evaluate(() => {
    const g = globalThis as unknown as { cafeMuts: string[]; cafeObs?: MutationObserver };
    g.cafeObs?.disconnect();
    g.cafeMuts = [];
    (g.cafeObs = new MutationObserver((l) => {
      for (const m of l) {
        const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement) as Element;
        g.cafeMuts.push(`${m.type} ${el.closest('[data-since]') ? 'clock' : el.className || el.tagName}`);
      }
    })).observe(document.querySelector('.hpane.cafe')!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const muts = () => w.evaluate(() => (globalThis as unknown as { cafeMuts: string[] }).cafeMuts);
  /** The MutationObserver delivers on a microtask, so under load its records can lag the DOM write: wait until the log stops growing before reading it, so the count is never a half-delivered batch (the old flake). */
  const stableMuts = async (): Promise<string[]> => {
    let prev = -1, cur = await muts();
    while (cur.length !== prev) {
      prev = cur.length;
      await w.waitForTimeout(40);
      cur = await muts();
    }
    return cur;
  };
  /** How many clocks are shown right now (a [data-since] not inside a hidden element): each ticks once when its text changes. */
  const shownClocks = () => w.evaluate(() => [...document.querySelectorAll<HTMLElement>('.hpane.cafe [data-since]')].filter((e) => !e.closest('[hidden]')).length);
  /** Moves the page's clock (not this process's) on by `ms`, firing no timers. */
  const ahead = async (ms: number) => w.clock.setSystemTime((await w.evaluate(() => Date.now())) + ms);

  // (1) A bubble and the quest log open: the tick writes only shown clock text, and renders no frame.
  await settle(w); // nothing in flight before we count frames
  const frames = (await canvasOf(w))!.frames, nOpen = await shownClocks();
  expect(nOpen).toBe(5); // the bubble's clock and the log's four
  await watch();
  await ahead(2 * MIN); // so every shown clock's text is due to change at the tick
  await w.clock.runFor(30_000);
  const seen = await stableMuts();
  expect(new Set(seen)).toEqual(new Set(['childList clock'])); // ONLY clock text changed — not the card, not the scene
  expect(seen.length).toBe(nOpen); // each shown clock written once (R19: only when the text differs)
  expect((await canvasOf(w))!.frames).toBe(frames); // no frame

  // (2) The dialogue open as well (the log stays open): each tick writes only the log's four clocks; the card's own
  // hidden clock never rewrites it, and typing never restarts.
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('Space'); // ml-pipeline, seated; focus in the box
  await w.clock.runFor(5000); // the seat-swap frames AND the dialogue's type-out both finish deterministically on the clock
  await skipTyping(w);
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with ml-pipeline');
  await expect(dlg(w).getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
  await expect(ch(w, 'ml-pipeline').locator('.bubble')).toBeHidden();
  await settle(w); // typing and the walk are done: the scene is still before we observe
  const settled = (await canvasOf(w))!.frames, logClocks = await shownClocks();
  expect(logClocks).toBe(4); // the log's four; the bubble is hidden behind the box
  const yes = await dlg(w).getByRole('button', { name: 'Yes', exact: true }).elementHandle();
  await watch();
  const ticks = 2;
  for (let i = 0; i < ticks; i++) {
    await ahead(MIN);
    await w.clock.runFor(30_000);
  }
  const twoTicks = await stableMuts();
  expect(new Set(twoTicks)).toEqual(new Set(['childList clock'])); // still only clock text — the card was not rewritten
  expect(twoTicks.length).toBe(ticks * logClocks); // the four log clocks, once per tick
  expect((await canvasOf(w))!.frames).toBe(settled); // no frame
  expect(await yes!.evaluate((b) => b.isConnected && b === document.activeElement)).toBe(true); // the same button, still focused (typing never restarted)

  // (3) With none open, the tick writes nothing.
  await w.keyboard.press('Escape'); // closes the box; focus on the map
  await expect(dlg(w)).toBeHidden();
  await w.keyboard.press('q');
  await expect(w.getByRole('complementary', { name: 'Quests' })).toBeHidden();
  await expect(ch(w, 'ml-pipeline').locator('.bubble')).toBeHidden();
  await settle(w);
  const beforeNone = (await canvasOf(w))!.frames;
  expect(await shownClocks()).toBe(0); // nothing shows a clock
  await watch();
  await ahead(4 * MIN);
  await w.clock.runFor(30_000);
  expect(await stableMuts()).toEqual([]);
  expect((await canvasOf(w))!.frames).toBe(beforeNone);
});

test('opening the quest log, or a bubble, after ten minutes shows the current waits, not stale ones', async () => {
  const file = fixture(), mlSince = read(file).asks.find((a) => a.id === 'k-ml')!.since;
  const w = await open(file, { clock: true });
  // both opened and closed once, so they were drawn with the old waits
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.keyboard.press('Escape');
  await ch(w, 'ml-pipeline').focus();
  await w.locator('.cafe-map').focus();
  // Ten minutes on, then frozen: the draw and the `now` read below see one instant, so a minute can't tick between them
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 10 * MIN);
  await w.keyboard.press('q');
  await ch(w, 'ml-pipeline').focus();
  const shown = await w.evaluate(() => ({
    now: Date.now(),
    clocks: [...document.querySelectorAll<HTMLElement>('.cafe-quests [data-since], .cafe-overlay .bubble:not([hidden]) [data-since]')].map((e) => [Number(e.dataset.since), e.textContent])
  }));
  expect(shown.clocks.length).toBe(5);
  for (const [since, text] of shown.clocks) expect(text).toBe(ago((shown.now - (since as number)) / MIN));
  // ml-pipeline's ask was 45 minutes old when the fixture was built, plus the launch, plus ten: the log and its bubble
  const ml = ago((shown.now - mlSince) / MIN);
  expect(ml).toMatch(/^5\dm$/);
  expect(shown.clocks.filter(([since]) => since === mlSince).map(([, t]) => t)).toEqual([ml, ml]);
});

test('no WebGL: the quest log still answers an ask', async () => {
  const w = await open(fixture(), { rigs: 0, args: ['--disable-gpu', '--disable-software-rasterizer'] });
  await expect(w.locator('.cafe-notice')).toHaveText("The café needs 3D graphics, which aren't available right now.");
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.getByRole('complementary', { name: 'Quests' }).locator('[data-quest="k-question"]').click();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with question-bot');
  await skipTyping(w);
  await expect(dlg(w).locator('.por')).toHaveText('D'); // no portrait without WebGL: the initial
  await dlg(w).getByRole('button', { name: '2. Dataset B' }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-question', 1]]);
  await expect(dlg(w)).toBeHidden();
});

test('the line’s tail chip lists the ones past the line, and each starts a talk; the chip reads “1 outside” for TEN', async () => {
  const extra = ['tmp-1a', 'tmp-2b', 'tmp-3c', 'tmp-4d', 'tmp-5e', 'tmp-6f', 'tmp-7g'];
  const w = await open(fixture((s) => {
    const base = s.sessions.find((x) => x.id === 'old-3d')!;
    extra.forEach((id, i) => {
      s.sessions.push({ ...base, id, name: id, pid: 53000 + i } as Session);
      s.asks.push({ ...s.asks.find((a) => a.id === 'k-docs')!, id: `k-${id}`, sessionId: id, itemId: null, since: Date.now() - (10 - i) * MIN });
    });
  }), { rigs: 16 }); // 8 in line, 6 working and resting, 1 outside, and you; the two youngest, tmp-6f and tmp-7g, past it
  await expect(w.locator('.cafe .cafe-more')).toHaveText('1 outside'); // only away agents listed (the ruling)
  const tail = w.locator('.cafe .cafe-inline');
  await expect(tail).toHaveText('+2 more in line');
  await tail.click();
  const list = w.locator('.cafe .cafe-inlinelist');
  await expect(list.locator('button[data-talk] b')).toHaveText(['tmp-6f', 'tmp-7g']);
  await list.locator('button[data-talk="tmp-7g"]').click();
  await expect(list).toBeHidden();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with tmp-7g');
  expect(await choices(w)).toEqual(['1. Commit now', '2. Wait', '3. Reply…', '4. Open thread', '5. Mark handled', `6. ${BYE}`]);
});

test('an agent already ended with an open ask still talks, from its button, the quest log and the line’s tail (5.2, A4)', async () => {
  const extra = ['tmp-1a', 'tmp-2b', 'tmp-3c', 'tmp-4d', 'tmp-5e', 'tmp-6f', 'tmp-7g'];
  const w = await open(fixture((s) => {
    const base = s.sessions.find((x) => x.id === 'old-3d')!;
    extra.forEach((id, i) => {
      s.sessions.push({ ...base, id, name: id, pid: 53000 + i } as Session);
      s.asks.push({ ...s.asks.find((a) => a.id === 'k-docs')!, id: `k-${id}`, sessionId: id, itemId: null, since: Date.now() - (10 - i) * MIN });
    });
    for (const id of ['docs-91', 'tmp-7g']) Object.assign(s.sessions.find((x) => x.id === id)!, { status: 'ended', pid: null });
  }), { rigs: 16 }); // ended agents with an open ask queue, as Home still shows the ask
  expect(await at(w, 'docs-91')).toBe('queued 5,10');
  // its button
  await talkTo(w, 'docs-91');
  await skipTyping(w);
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91');
  await w.keyboard.press('Escape');
  await expect(dlg(w)).toBeHidden();
  await settle(w); // the player walks back home (5.10): let it finish before the next talk
  // the line's tail
  await w.locator('.cafe .cafe-inline').click();
  await w.locator('.cafe .cafe-inlinelist button[data-talk="tmp-7g"]').click();
  await skipTyping(w);
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with tmp-7g');
  await w.keyboard.press('Escape');
  await settle(w);
  // the quest log, answered from the box
  await w.locator('.cafe-map').focus();
  await w.keyboard.press('q');
  await w.getByRole('complementary', { name: 'Quests' }).locator('[data-quest="k-docs"]').click();
  await expect(dlg(w)).toHaveAttribute('aria-label', 'Talking with docs-91'); // the player walks there first (5.10), then the box opens
  await skipTyping(w);
  await dlg(w).getByRole('button', { name: 'Commit now' }).click();
  // a text ask's option is typed (asks.answerOption sends it, builtins.ts)
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'send').map((c) => c.args)).toEqual([['docs-91', 'Commit now', 'k-docs']]);
  await expect(dlg(w)).toBeHidden();
});

test('DA4 computed styles: the box is min(760px, 100% − 24px) wide, 12 px from the bottom, with a 2 px border, a 104 × 104 portrait and a name plate across the top border', async () => {
  const w = await open(fixture());
  await spaceOnMap(w);
  await expect(dlg(w).locator('.por canvas')).toBeAttached({ timeout: 20_000 }); // the portrait, rendered at 128
  const s = await w.evaluate(() => {
    const stage = document.querySelector('.cafe-stage')!.getBoundingClientRect(), box = document.querySelector('.cafe-dlg')!, b = box.getBoundingClientRect();
    const por = box.querySelector('.por')!, p = por.getBoundingClientRect(), c = getComputedStyle(box), pc = getComputedStyle(por), canvas = por.querySelector('canvas')!;
    const plate = getComputedStyle(box.querySelector('.plate h2')!), h2 = box.querySelector('.plate h2')!.getBoundingClientRect();
    const who = box.querySelector('.plate .who')!.getBoundingClientRect();
    return {
      // the plate straddles the top border (its top above the frame, its bottom below the 2 px border); the agent stays inside
      straddle: [h2.top < b.top, h2.bottom > b.top + 2, who.top > b.top + 2],
      w: b.width, want: Math.min(760, stage.width - 24), bottom: stage.bottom - b.bottom, centre: Math.round(b.left + b.width / 2 - (stage.left + stage.width / 2)),
      border: [c.borderTopWidth, c.borderTopStyle, c.borderTopColor, c.borderRadius], por: [p.width, p.height, pc.borderTopWidth, pc.borderRadius],
      canvas: [canvas.width, canvas.height], plate: [plate.backgroundColor, plate.color]
    };
  });
  expect(s.w).toBe(s.want);
  expect(s.bottom).toBe(12);
  expect(s.centre).toBe(0);
  expect(s.border).toEqual(['2px', 'solid', 'rgb(43, 33, 28)', '12px']);
  expect(s.por).toEqual([104, 104, '2px', '12px']);
  expect(s.canvas).toEqual([128, 128]);
  expect(s.plate).toEqual(['rgb(14, 124, 116)', 'rgb(255, 255, 255)']);
  expect(s.straddle).toEqual([true, true, true]);
});

test('DA5 computed styles: the quest panel is 300 px wide at 42 px from the top, with rows on a 22 px | 1fr | auto grid', async () => {
  const w = await open(fixture());
  await w.locator('.cafe .cafe-questbtn').click();
  const s = await w.evaluate(() => {
    const stage = document.querySelector('.cafe-stage')!.getBoundingClientRect(), log = document.querySelector('aside.cafe-quests')!, r = log.getBoundingClientRect();
    const row = log.querySelector('[data-quest]')!, g = getComputedStyle(row), n = getComputedStyle(row.querySelector('.n')!);
    const cols = g.gridTemplateColumns.split(' ');
    const name = row.querySelector('.nm')!.getBoundingClientRect(), t = row.querySelector('.t')!.getBoundingClientRect(), rr = row.getBoundingClientRect();
    return {
      at: [r.left - stage.left, r.top - stage.top, r.width], radius: getComputedStyle(log).borderRadius, display: g.display, cols: cols.length, first: cols[0],
      // 1fr takes the rest: the name column runs up to the time, which hugs the row's right padding (12 px)
      fill: Math.round(t.left - name.right), tRight: Math.round(rr.right - t.right), n: [n.width, n.height, n.borderRadius]
    };
  });
  expect(s).toEqual({ at: [12, 42, 300], radius: '12px', display: 'grid', cols: 3, first: '22px', fill: 8, tRight: 12, n: ['20px', '20px', '50%'] });
});

test('dialogue text types out, any key skips, then Enter picks the choice (T3.5)', async () => {
  const w = await open(fixture(), { clock: true });
  // Pause the clock so load can't affect typing timing
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 100);
  await spaceOnMap(w);
  await expect(dlg(w)).toBeVisible();

  // Check that full text exists in .sr for screen readers
  const sr = dlg(w).locator('.body .sr');
  await expect(sr).toBeAttached({ timeout: 1000 });
  await expect(sr).toHaveText(/Run npm install/);

  // Typing spans inside .q should be aria-hidden during typing
  const typingSpans = dlg(w).locator('.body .q span[aria-hidden="true"]:not(.sr)');
  await expect(typingSpans.first()).toBeAttached();

  // Run for 100ms to ensure typing is mid-progress (40 char/s = 4 chars)
  await w.clock.runFor(100);

  // C1: Press Tab to skip typing (Tab doesn't activate a choice like Space/Enter would)
  await w.keyboard.press('Tab');

  // The skip must not have picked the choice
  expect((await fakeCalls(w)).filter((c) => c.method === 'answerOption')).toEqual([]);

  // After skipping, the full message should be visible
  await expect(dlg(w).locator('.body .q')).toContainText('Run npm install');

  // Now Enter should pick the first choice (Yes)
  await w.keyboard.press('Enter');

  // Should have called answerOption for Yes (option 0)
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-ml', 0]]);
  await expect(dlg(w)).toBeHidden();
});

test('Enter mid-typing skips without picking the choice (C1, I6)', async () => {
  const w = await open(fixture(), { clock: true });
  // Pause the clock so load can't affect typing timing
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 100);
  await spaceOnMap(w);
  await expect(dlg(w)).toBeVisible();
  await w.clock.runFor(100); // 40 char/s = 4 chars, mid-typing
  await w.keyboard.press('Enter');
  expect((await fakeCalls(w)).filter((c) => c.method === 'answerOption')).toEqual([]);
  await expect(dlg(w)).toBeVisible();
  await w.keyboard.press('Enter');
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-ml', 0]]);
});

test('click on portrait mid-typing skips (I3, I6)', async () => {
  const w = await open(fixture(), { clock: true });
  // Pause the clock so load can't affect typing timing
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 100);
  await spaceOnMap(w);
  await expect(dlg(w)).toBeVisible();
  await w.clock.runFor(100); // 40 char/s = 4 chars, mid-typing
  await dlg(w).locator('.por').click();
  await expect(dlg(w).locator('.caret')).toHaveCount(0, { timeout: 200 });
  await expect(dlg(w).locator('.body .q')).toContainText('Run npm install');
});

test("typing doesn't restart on tick with unchanged dialogue content (I6)", async () => {
  const MIN = 60_000;
  const file = fixture();
  const w = await open(file, { clock: true });
  // Position clock so tick is due in 1s, then pause it before opening the dialog
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 2 * MIN - 1000);
  await spaceOnMap(w);
  await expect(dlg(w)).toBeVisible();
  await w.clock.runFor(500); // typing runs at 40 char/s, 500ms = 20 chars (minus startup frames)
  const qText = dlg(w).locator('.body .q');
  const partialText = (await qText.textContent())!.replace(/any key to skip$/, '').trim();
  expect(partialText.length).toBeGreaterThanOrEqual(18);
  expect(partialText.length).toBeLessThanOrEqual(22);
  await w.clock.runFor(500); // tick fires here, another 500ms = 20 more chars
  const afterTick = (await qText.textContent())!.replace(/any key to skip$/, '').trim();
  expect(afterTick.length).toBeGreaterThanOrEqual(38);
  expect(afterTick.length).toBeLessThanOrEqual(42);
});

test("typing doesn't restart on Snapshot update mid-typing (I6, M6)", async () => {
  const file = fixture();
  const w = await open(file, { clock: true });
  // Pause the clock before opening the dialog so load can't add characters during the test
  await w.clock.pauseAt((await w.evaluate(() => Date.now())) + 100);
  await spaceOnMap(w);
  await expect(dlg(w)).toBeVisible();
  await w.clock.runFor(500); // typing runs at 40 char/s, 500ms = 20 chars (minus startup frames)
  const qText = dlg(w).locator('.body .q');
  const before = (await qText.textContent())!.replace(/any key to skip$/, '').trim();
  expect(before.length).toBeGreaterThanOrEqual(18);
  expect(before.length).toBeLessThanOrEqual(22);
  // Push a Snapshot update (unrelated session's lastActivity)
  const snap = read(file);
  await patchSnapshot(f!.app, {
    sessions: snap.sessions.map((s) => (s.id === 'build-01' ? { ...s, lastActivity: Date.now() + 10000 } : s))
  });
  await w.clock.runFor(10);
  const after = (await qText.textContent())!.replace(/any key to skip$/, '').trim();
  expect(after.length).toBeGreaterThanOrEqual(before.length); // typing continued (didn't restart)
  expect(after.length).toBeLessThanOrEqual(before.length + 2);
  await w.clock.runFor(500);
  const later = (await qText.textContent())!.replace(/any key to skip$/, '').trim();
  expect(later.length).toBeGreaterThanOrEqual(38);
  expect(later.length).toBeLessThanOrEqual(42); // typing didn't restart after Snapshot update
});
