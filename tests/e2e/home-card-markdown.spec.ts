// An ask's message on the Home and Overview cards renders as Markdown, as the thread does: its list is a list,
// its paragraphs stay apart, the question keeps its inline code, and HTML in the agent's text stays text.
// MOCK: FakeCore stands in for Core (see ./app.ts). Light and dark screenshots go to /tmp/card-markdown-shots/.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, type FakeApp } from './app';
import { homeFixture } from './home-fixture';

const SHOTS = '/tmp/card-markdown-shots';
const QUESTION = 'Should I go ahead with `brew install mermaid-cli`?';
const CONTEXT = [
  'The diagrams need the Mermaid CLI, which is not installed here.',
  '',
  '- **Package:** `@mermaid-js/mermaid-cli`, from Homebrew',
  '- **Dependencies:** Node, and Puppeteer for the rendering',
  '- **Browser:** a headless Chromium, about 170 MB',
  '- **Time:** two or three minutes on this connection',
  '- **Undo:** `brew uninstall mermaid-cli`',
  '',
  'It is a one-off install; the diagrams render offline after that. <img src=x onerror="window.__xss=1">'
].join('\n');
const MESSAGE = `${CONTEXT}\n\n${QUESTION}`;

let f: FakeApp;
test.afterEach(async () => f?.close());

/** Home's fixture with infra-5e's ask made the screenshot's: a blocked text ask with a list in its message. */
function fixture(): string {
  const file = homeFixture();
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ask = snap.asks.find((a: { id: string }) => a.id === 'k-infra');
  Object.assign(ask, { question: QUESTION, context: CONTEXT });
  const item = snap.threads['infra-5e'].find((i: { id: string }) => i.id === ask.itemId);
  item.text = MESSAGE;
  fs.writeFileSync(file, JSON.stringify(snap));
  return file;
}

async function check(w: Page, view: string): Promise<void> {
  const card = w.locator('.feed [data-card="k-infra"]');
  await expect(card.locator('.kind')).toContainText('Blocked on you');
  await expect(card.locator('.q')).toHaveText('Should I go ahead with brew install mermaid-cli?');
  await expect(card.locator('.q code')).toHaveText('brew install mermaid-cli');
  const ctx = card.locator('.ctx.md');
  await expect(ctx.locator('ul > li')).toHaveText([
    'Package: @mermaid-js/mermaid-cli, from Homebrew',
    'Dependencies: Node, and Puppeteer for the rendering',
    'Browser: a headless Chromium, about 170 MB',
    'Time: two or three minutes on this connection',
    'Undo: brew uninstall mermaid-cli'
  ]);
  await expect(ctx.locator('li strong')).toHaveText(['Package:', 'Dependencies:', 'Browser:', 'Time:', 'Undo:']);
  await expect(ctx.locator('li code')).toHaveText(['@mermaid-js/mermaid-cli', 'brew uninstall mermaid-cli']);
  await expect(ctx.locator(':scope > p')).toHaveCount(2);
  await expect(ctx).not.toContainText(' - **');
  await expect(ctx.locator('img')).toHaveCount(0);
  await expect(ctx).toContainText('<img src=x onerror="window.__xss=1">');
  expect(await w.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();

  // Kept compact: folded behind the fade, Show all opens it and Show less folds it again
  await expect(ctx).toHaveClass(/\blong\b/);
  const folded = (await ctx.boundingBox())!.height;
  expect(folded).toBeLessThanOrEqual(133);
  await card.getByRole('button', { name: 'Show all' }).click();
  await expect(card.locator('.ctx.md')).not.toHaveClass(/\blong\b/);
  expect((await card.locator('.ctx.md').boundingBox())!.height).toBeGreaterThan(folded);
  await card.getByRole('button', { name: 'Show less' }).click();
  await expect(card.locator('.ctx.md')).toHaveClass(/\blong\b/);

  fs.mkdirSync(SHOTS, { recursive: true });
  await card.scrollIntoViewIfNeeded();
  await w.mouse.move(0, 0); // no hover on the shots
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    await card.screenshot({ path: path.join(SHOTS, `${view}-${colorScheme}.png`) });
  }
  await card.getByRole('button', { name: 'Show all' }).click();
  await w.mouse.move(0, 0);
  for (const colorScheme of ['light', 'dark'] as const) {
    await w.emulateMedia({ colorScheme });
    await card.screenshot({ path: path.join(SHOTS, `${view}-${colorScheme}-open.png`) });
  }
}

test('Home: the ask card shows its message as Markdown, and its question keeps the code', async () => {
  f = await launchFake(fixture());
  await expect(f.window.locator('.hpane .hhead')).toBeVisible();
  await f.window.keyboard.press('Meta+1');
  await expect(f.window.locator('.hpane .hhead .name')).toHaveText('Home');
  await check(f.window, 'home');
});

test('Overview: the ask card shows its message as Markdown, and its question keeps the code', async () => {
  f = await launchFake(fixture());
  const w = f.window;
  await expect(w.locator('.hpane .hhead')).toBeVisible();
  await w.keyboard.press('Meta+2');
  await expect(w.locator('.hpane .hhead .name')).toHaveText('Overview');
  await check(w, 'overview');
});
