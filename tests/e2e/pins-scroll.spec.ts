// Two or more pinned asks scroll as a list, and a long ask's message scrolls inside it. A Snapshot or the waiting
// clocks' tick redrew every pin, so the list and the message kept jumping back to the top while being read.
// Invented words. MOCK: FakeCore stands in for Core (see ./app.ts).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { launchFake, patchSnapshot, type FakeApp } from './app';
import { HOME_NOW, homeFixture } from './home-fixture';
import type { Ask } from '../../src/shared/types';

const LONG = Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1} about the sprocket, the lid and the striped widget.`).join('\n\n');

let f: FakeApp;
test.afterEach(async () => f?.close());

/** Home's fixture with infra-5e waiting on three long asks. */
function fixture(): { file: string; asks: Ask[] } {
  const file = homeFixture({ now: HOME_NOW });
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const base = snap.asks.find((a: Ask) => a.id === 'k-infra') as Ask;
  const asks = [0, 1, 2].map((i): Ask => ({ ...base, id: `k-long-${i}`, question: `Long question ${i}?`, context: LONG, options: [], since: HOME_NOW - (50 - i * 10) * 60_000 }));
  snap.asks = [...snap.asks.filter((a: Ask) => a.id !== 'k-infra'), ...asks];
  fs.writeFileSync(file, JSON.stringify(snap));
  return { file, asks: snap.asks };
}

test('the pinned asks and a pinned message keep their scroll and focus through Snapshots and clock ticks', async () => {
  const { file, asks } = fixture();
  f = await launchFake(file);
  const w = f.window;
  await w.clock.install({ time: HOME_NOW });
  await w.reload();
  await w.locator('.side [data-ask="k-long-0"]').click();
  const list = w.locator('.pins .apins'), ctx = w.locator('#pin-k-long-1 .ctx');
  await expect(list.locator('.ask')).toHaveCount(3);
  expect(await list.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  expect(await ctx.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);

  await list.evaluate((e) => (e.scrollTop = 150));
  await ctx.evaluate((e) => (e.scrollTop = 60));
  // Focus on another ask's button, without scrolling the list to it
  await w.locator('#pin-k-long-2 [data-dismiss]').evaluate((b: HTMLElement) => b.focus({ preventScroll: true }));
  const clockText = await w.locator('#pin-k-long-0 .lbl').textContent();

  for (let i = 0; i < 4; i++) await patchSnapshot(f.app, { asks: asks.map((a) => ({ ...a })) });
  await w.clock.runFor(3 * 60_000); // the waiting clocks tick
  await expect(w.locator('#pin-k-long-0 .lbl')).not.toHaveText(clockText!); // the clock did move
  // An ask's own change redraws it, keeping its message's place
  await patchSnapshot(f.app, { asks: asks.map((a) => (a.id === 'k-long-1' ? { ...a, question: 'Long question 1, reworded?' } : a)) });
  await expect(w.locator('#pin-k-long-1 .q')).toHaveText('Long question 1, reworded?');

  expect(await list.evaluate((e) => e.scrollTop)).toBe(150);
  expect(await ctx.evaluate((e) => e.scrollTop)).toBe(60);
  expect(await w.evaluate(() => document.activeElement?.closest('.ask')?.id)).toBe('pin-k-long-2');
});

test('a selection in a pinned message survives a Snapshot and a clock tick', async () => {
  const { file, asks } = fixture();
  f = await launchFake(file);
  const w = f.window;
  await w.clock.install({ time: HOME_NOW });
  await w.reload();
  await w.locator('.side [data-ask="k-long-0"]').click();
  const ctx = w.locator('#pin-k-long-1 .ctx');
  await expect(ctx).toBeVisible();
  await ctx.evaluate((e) => getSelection()!.selectAllChildren(e.querySelector('p')!));
  for (let i = 0; i < 3; i++) await patchSnapshot(f.app, { asks: asks.map((a) => ({ ...a })) });
  await w.clock.runFor(3 * 60_000);
  expect(await w.evaluate(() => getSelection()!.toString())).toContain('Paragraph 1 about the sprocket');
});
