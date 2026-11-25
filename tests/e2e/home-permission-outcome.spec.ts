// What a permission answer did, on the Home card (the impact-testing agent's prompts, answered Yes twice with no sign
// they ran). MOCK: FakeCore stands in for Core (see ./app.ts); its answerOption returns the fixture's sendResult.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { fakeCalls, launchFake, type FakeApp } from './app';
import { homeFixture } from './home-fixture';
import type { SendResult } from '../../src/shared/types';

let f: FakeApp;
test.afterEach(async () => f?.close());

const APPROVED = "Approved — the prompt closed and the impact-testing agent carried on. Its output shows in that agent's own view, not this thread. Typed into tmux pane web:0 at 17:09";
const WAITING = 'Still waiting — the prompt is still on screen. Typed into tmux pane web:0 at 17:09';

/** Home, with web-b8's permission prompt raised by a background agent. */
async function openHome(sendResult: SendResult) {
  const file = homeFixture({ sendResult });
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j.closeOnAnswer = !sendResult.ok || !sendResult.receipt.startsWith('Still waiting');
  const web = j.asks.find((a: { id: string }) => a.id === 'k-web');
  web.context = 'Bash command · from the impact-testing agent\nnpm install';
  fs.writeFileSync(file, JSON.stringify(j));
  f = await launchFake(file);
  await f.window.keyboard.press('Meta+1');
  const card = f.window.locator('.feed [data-card="k-web"]');
  await expect(card).toBeVisible();
  return { w: f.window, card };
}

test("a background agent's prompt says who asked, and Yes shows that it went ahead", async () => {
  const { w, card } = await openHome({ ok: true, receipt: APPROVED });
  await expect(card).toContainText('Asked by the impact-testing agent, a background agent of this session');
  await card.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(w.locator('.feed .fr.rc')).toContainText(APPROVED);
  await expect(card).toHaveCount(0);
});

test('still waiting: the card stays, says so, and Try again presses the same option', async () => {
  const { w, card } = await openHome({ ok: true, receipt: WAITING });
  await card.getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(card.locator('.held')).toContainText('Still waiting — the prompt is still on screen');
  await expect(w.locator('.feed .fr.rc')).toHaveCount(0);
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(async () => (await fakeCalls(w)).filter((c) => c.method === 'answerOption').map((c) => c.args)).toEqual([['k-web', 0], ['k-web', 0]]);
});
