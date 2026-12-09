// Summarize (main spec, "Summarize"): the thread header's button, its panel, the cache and Refresh, the palette, and the
// reason shown without a model. MOCK: FakeCore runs the real Summaries with a fake model (src/main/fake-core.ts), which
// answers after 300 ms with how many messages it read; no model is called.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, openAgent, type FakeApp } from './app';
import type { Snapshot } from '../../src/shared/types';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
let f: FakeApp;

type Call = { method: string; args: unknown[] };
const callsOf = async (method: string) =>
  (await f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls())).filter((c) => c.method === method);
const btn = () => f.window.locator('.main .head .hsum');
const panel = () => f.window.getByRole('region', { name: 'Thread summary' });

test.afterEach(async () => f?.close());

test('Summarize shows progress, then the panel; reopened it shows the kept summary, and Refresh makes a new one', async () => {
  f = await launchFake();
  await openAgent(f.window, 'claymore-b8');
  await expect(btn()).toHaveAttribute('aria-label', 'Summarize this thread');
  await btn().click();
  await expect(btn()).toHaveAttribute('aria-busy', 'true'); // the fake model takes 300 ms
  await expect(panel()).toContainText('Summarizing…');
  await expect(panel().locator('.rbody')).toContainText('FakeCore read 3 messages'); // 3 agent messages; tool lines aren't counted
  await expect(btn()).not.toHaveAttribute('aria-busy', 'true');
  await expect(panel().locator('.sumeta')).toHaveText(/^Summarized \d\d:\d\d, 3 messages$/);
  await expect(panel().locator('.rbody strong').first()).toHaveText('Doing'); // through renderMarkdown
  // .main's grid rows are positional: the panel sits inside .pins, so the messages still start below it, and the
  // status icon is still right before the bell (ask-for-status spec 5.1)
  const [pins, msgs] = await Promise.all([f.window.locator('.main .pins').boundingBox(), f.window.locator('.main .msgs').boundingBox()]);
  expect(msgs!.y).toBeGreaterThanOrEqual(pins!.y + pins!.height - 1);
  expect(await f.window.locator('.main .head .aski').evaluate((e) => e.nextElementSibling?.classList.contains('bell'))).toBe(true);
  expect(await btn().evaluate((e) => e.nextElementSibling?.classList.contains('aski'))).toBe(true);
  await btn().click(); // a second click while it shows: the kept summary, no new call
  await panel().getByRole('button', { name: 'Close the summary' }).click();
  await expect(panel()).toHaveCount(0);

  await btn().click();
  await expect(panel().locator('.rbody')).toContainText('FakeCore read 3 messages');
  expect((await callsOf('summarize')).map((c) => c.args)).toEqual([[CLAYMORE, false], [CLAYMORE, false], [CLAYMORE, false]]);
  await panel().getByRole('button', { name: 'Refresh' }).click();
  await expect(panel().getByRole('button', { name: 'Summarizing…' })).toBeDisabled();
  await expect(panel().getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect((await callsOf('summarize')).at(-1)?.args).toEqual([CLAYMORE, true]);
});

test('with a summary shown, the open ask keeps its answer buttons in view and clickable, before and after a send', async () => {
  f = await launchFake();
  // A short window, so the pins row and the messages compete for height (1cfc5a3 cut the ask off here)
  await f.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1180, 520));
  await openAgent(f.window, 'claymore-b8');
  const ask = f.window.locator('.pins .ask'), acts = ask.locator('.acts button');
  await btn().click();
  await expect(panel().locator('.rbody')).toContainText('FakeCore read 3 messages');
  // Copy and Refresh are on the panel's header line, in view without scrolling the panel
  for (const name of ['Copy', 'Refresh']) await expect(panel().locator('.sumbar').getByRole('button', { name })).toBeVisible();
  const inView = async () => {
    const [pins, msgs] = await Promise.all([f.window.locator('.main .pins').boundingBox(), f.window.locator('.main .msgs').boundingBox()]);
    const a = (await ask.boundingBox())!;
    expect(a.y + a.height).toBeLessThanOrEqual(pins!.y + pins!.height + 1); // the ask whole, not clipped by the pins row
    expect(msgs!.y).toBeGreaterThanOrEqual(pins!.y + pins!.height - 1);
    await expect(acts).toHaveCount(5); // the two options, Answer in thread, Mark handled, + (to-do)
    // Each button is the top element at its centre, without scrolling anything into view
    for (const b of await acts.all()) expect(await b.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === e;
    })).toBe(true);
  };
  await inView();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.fill('one more thing');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await inView();
  await ask.getByRole('button', { name: 'Mark handled' }).click();
  await expect.poll(async () => (await callsOf('markHandled')).length).toBe(1);
});

test('without a model the button says why on hover, and the panel links to Model settings', async () => {
  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Snapshot;
  snap.settings.classifier = { provider: 'off' };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-')), 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(snap));
  f = await launchFake(file);
  await openAgent(f.window, 'claymore-b8');
  await expect(btn()).toHaveAttribute('aria-disabled', 'true');
  await btn().hover();
  await expect(f.window.locator('.tipbox')).toHaveText('No model is set up: Settings > Model settings');
  await btn().click({ force: true }); // aria-disabled, which Playwright won't click by itself; a person can
  await expect(panel().getByRole('alert')).toHaveText('No model is set up: Settings > Model settings');
  expect(await callsOf('summarize')).toEqual([]); // nothing was sent
  await panel().getByRole('button', { name: 'Model settings' }).click();
  await expect(f.window.getByRole('dialog', { name: 'Settings' }).locator('.spane .head .name')).toHaveText('Model settings');
});

test('Agent: Summarize Thread in the palette opens the panel for the open agent', async () => {
  f = await launchFake();
  await openAgent(f.window, 'claymore-b8');
  await f.window.keyboard.press('Meta+Shift+P');
  await f.window.keyboard.type('summarize');
  await expect(f.window.getByRole('dialog', { name: 'Command palette' }).getByRole('option').first()).toContainText('Agent: Summarize Thread');
  await f.window.keyboard.press('Enter');
  await expect(panel().locator('.rbody')).toContainText('FakeCore read 3 messages');
});
