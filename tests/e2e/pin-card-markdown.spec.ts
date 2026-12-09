// The ask pinned above a session's thread shows a long message as the thread's Markdown: its paragraphs stay apart
// and its table is a table, in a bounded box that scrolls above the ask's buttons. Invented words, the shape of the real message.
// MOCK: FakeCore stands in for Core (see ./app.ts). Light and dark screenshots go to /tmp/pin-card-markdown-shots/.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, type FakeApp } from './app';
import { homeFixture } from './home-fixture';

const SHOTS = '/tmp/pin-card-markdown-shots';
const QUESTION = 'Should I wire that up, and also start the striped widget build now?';
const CONTEXT = [
  'The gizmo builds on both other platforms with no code changes.',
  '',
  '| Part | Plinth | Wobble |',
  '| --- | --- | --- |',
  '| **Open the lid** | works | `lid --open` |',
  '| Tray badge | works | needs a shim |',
  '',
  '**What differs:** sprockets, the top shelf or side drawer, start at boot.',
  '',
  '**What it costs:** one more build step per release.'
].join('\n');

let f: FakeApp;
test.afterEach(async () => f?.close());

/** Home's fixture with infra-5e's ask made the long message's. */
function fixture(): string {
  const file = homeFixture();
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ask = snap.asks.find((a: { id: string }) => a.id === 'k-infra');
  Object.assign(ask, { question: QUESTION, context: CONTEXT, options: [] });
  snap.threads['infra-5e'].find((i: { id: string }) => i.id === ask.itemId).text = `${CONTEXT}\n\n${QUESTION}`;
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

test('the pinned ask shows its paragraphs and table, not one run-on line', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  await w.locator('.side [data-ask="k-infra"]').click();
  const pin = w.locator('#pin-k-infra');
  await expect(pin).toBeVisible();
  await expect(pin.locator('.q')).toHaveText(QUESTION);
  const ctx = pin.locator('.ctx.md');
  await expect(ctx.locator('table th')).toHaveText(['Part', 'Plinth', 'Wobble']);
  await expect(ctx.locator('table tbody tr')).toHaveCount(2);
  await expect(ctx.locator('td strong')).toHaveText('Open the lid');
  await expect(ctx.locator('td code')).toHaveText('lid --open');
  await expect(ctx.locator(':scope > p')).toHaveCount(3);
  await expect(ctx.locator(':scope > p strong')).toHaveText(['What differs:', 'What it costs:']);
  await expect(ctx).not.toContainText('| Part |');

  // Bounded: the message scrolls inside the ask rather than push the thread off the window, and the ask's buttons
  // stay in view below it
  expect((await w.locator('.pins').boundingBox())!.height).toBeLessThanOrEqual(230);
  expect(await ctx.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  const [pins, reply] = await Promise.all([w.locator('.pins').boundingBox(), pin.getByRole('button', { name: 'Answer in thread' }).boundingBox()]);
  expect(reply!.y + reply!.height).toBeLessThanOrEqual(pins!.y + pins!.height);

  // A yes/no question: no answer buttons, only the ways to reply
  await expect(pin.locator('[data-answer]')).toHaveCount(0);
  await expect(pin.getByRole('button', { name: 'Answer in thread' })).toBeVisible();

  fs.mkdirSync(SHOTS, { recursive: true });
  await w.mouse.move(0, 0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    await w.locator('.pins').screenshot({ path: path.join(SHOTS, `pin-${colorScheme}.png`) });
  }
});
