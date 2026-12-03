// npm run site:shots: the marketing site's screenshots (site/shots/), from the dev build on FakeCore with the invented
// data in ./fixture.ts. Launched as e2e tests launch it (tests/e2e/app.ts): SWITCHBOARD_BACKGROUND=1, a temp data
// folder, stubs first on PATH. Nothing here reads this Mac's ~/.claude, tmux, hosts or the installed app.
import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchFake, openAgent, openSettings, type FakeApp } from '../e2e/app';
import { siteFixture, SITE_NOW } from './fixture';
import type { Settings } from '../../src/shared/types';
import { renderMarkdown } from '../../src/renderer/markdown';

const OUT = path.resolve(import.meta.dirname, '../../site/shots');
const MODES = ['light', 'dark'] as const;
type Mode = (typeof MODES)[number];

async function launch(appearance: Partial<Settings['appearance']> = {}): Promise<FakeApp> {
  const f = await launchFake(siteFixture({ settings: { appearance } }));
  await f.window.clock.install({ time: SITE_NOW });
  await f.window.reload();
  await f.window.locator('html[data-keys-ready]').waitFor({ state: 'attached' });
  // 1280×800 at 2x, as on a Retina screen, so the shots stay sharp on one.
  const cdp = await f.window.context().newCDPSession(f.window);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  return f;
}

/**
 * Saves the window, or just `part` of it with `pad` px around, as site/shots/<name>.png, squeezed with pngquant when
 * it's there. A part keeps the app's text big enough to read at the site's column width.
 */
async function shot(w: Page, name: string, part?: Locator, pad = 0): Promise<void> {
  await w.mouse.move(1279, 799); // no hover on the shots
  await w.waitForTimeout(250); // transitions settle
  const file = path.join(OUT, `${name}.png`);
  const b = part && (await part.boundingBox());
  const clip = b ? { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: Math.min(1280, b.width + 2 * pad), height: Math.min(800, b.height + 2 * pad) } : undefined;
  await w.screenshot({ path: file, animations: 'disabled', caret: 'hide', ...(clip && { clip }) });
  try {
    execFileSync('pngquant', ['--force', '--skip-if-larger', '--quality', '80-95', '--output', file, file]);
  } catch {} // ponytail: optional squeeze; the plain PNG is fine without it
}

async function eachMode(w: Page, name: string, part?: Locator, pad = 0): Promise<void> {
  for (const m of MODES) {
    await w.emulateMedia({ colorScheme: m });
    await shot(w, `${name}-${m}`, part, pad);
  }
}

let f: FakeApp | undefined;
test.beforeAll(() => fs.mkdirSync(OUT, { recursive: true }));
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

test('home views', async () => {
  f = await launch();
  const w = f.window;
  await w.keyboard.press('Meta+1');
  await expect(w.locator('.main')).toContainText('nightly import');
  await eachMode(w, 'home');
  const main = w.locator('.main');
  await w.keyboard.press('Meta+2');
  await eachMode(w, 'overview', main);
  await w.keyboard.press('Meta+3');
  await eachMode(w, 'focus', main);
  await w.keyboard.press('Meta+1');
  const update = w.locator('.feed article.fc', { hasText: 'nightly import' });
  await update.getByRole('button', { name: 'Show all' }).click();
  await update.scrollIntoViewIfNeeded();
  await eachMode(w, 'update', update, 1);
});

test('a thread, with a reply typed', async () => {
  f = await launch();
  const w = f.window;
  await openAgent(w, 'acme-api');
  await w.getByRole('textbox', { name: 'Message acme-api' }).fill('Cursors are right. Keep the default page size at 50, and open the PR when the docs are done.');
  await eachMode(w, 'thread', w.locator('.main'));
});

test('search and the command palette', async () => {
  f = await launch();
  const w = f.window;
  const overlay = w.locator('[role="dialog"][aria-label="Search all sessions"]');
  await w.keyboard.press('Shift+Meta+f');
  await overlay.locator('input[type="text"]').fill('staging');
  await expect(overlay.locator('.count')).toBeVisible();
  await eachMode(w, 'search', overlay);
  await w.keyboard.press('Escape');
  await w.keyboard.press('Meta+Shift+p');
  const commands = w.getByRole('dialog', { name: 'Command palette' });
  await commands.getByRole('combobox').fill('>ask');
  await eachMode(w, 'commands', commands);
});

test('settings screens', async () => {
  f = await launch();
  const w = f.window;
  for (const [screen, name] of [['Model settings', 'model'], ['Notifications', 'notifications']] as const) {
    await openSettings(w, screen);
    await eachMode(w, name, w.getByRole('dialog', { name: 'Settings' }));
  }
});

// The same overview in other palettes, one mode each.
for (const [palette, mode] of [['paper', 'light'], ['solar', 'dark'], ['dusk', 'dark'], ['forest', 'light']] as [string, Mode][]) {
  test(`palette ${palette}`, async () => {
    f = await launch({ palette });
    await f.window.emulateMedia({ colorScheme: mode });
    await f.window.keyboard.press('Meta+2');
    await shot(f.window, `palette-${palette}-${mode}`);
  });
}

// site/install.html: docs/INSTALL.md through the app's own Markdown renderer, so the site's guide stays the repo's.
// The renderer keeps a message's line breaks; the guide's are only its source wrapping, so they become spaces.
test('install guide page', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const md = fs.readFileSync(path.join(root, 'docs/INSTALL.md'), 'utf8');
  const page = fs.readFileSync(path.join(import.meta.dirname, 'install.template.html'), 'utf8');
  fs.writeFileSync(path.join(root, 'site/install.html'), page.replace('<!-- guide -->', renderMarkdown(md).replaceAll('<br>', ' ')));
});
