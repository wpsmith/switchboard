// The Appearance screen in the Settings modal (colour palettes spec 5.8, 5.9 "Deleting from a card"): mode, the ten
// palette cards, Your palettes, and the logo-mark switch. Each choice writes at once through updateSettings.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); its call log shows each updateSettings.
import { test, expect, type Page } from '@playwright/test';
import { fakeCalls, launchWithAppearance, type FakeApp } from './app';
import type { Settings } from '../../src/shared/types';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

const modal = (w: Page) => w.getByRole('dialog', { name: 'Settings' });
const pane = (w: Page) => modal(w).locator('.spane');
const writes = async (w: Page) => (await fakeCalls(w)).filter((c) => c.method === 'updateSettings').map((c) => c.args[0]);
const token = (w: Page, name: string) => w.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(`--${n}`).trim(), name);

async function open(a: Partial<Settings['appearance']> = {}): Promise<Page> {
  f = await launchWithAppearance(a);
  const w = f.window;
  await expect(w.locator('.main .head .name')).not.toBeEmpty();
  await w.evaluate(() => (window as unknown as { inbox: { executeCommand(id: string, args: unknown): Promise<unknown> } }).inbox.executeCommand('settings.open', { screen: 'appearance' }));
  await expect(pane(w).locator('.head .name')).toHaveText('Appearance');
  return w;
}

const IDS = ['switchboard', 'paper', 'slate', 'contrast', 'solar', 'forest', 'dusk', 'graphite', 'rose', 'ocean'];
const CARDS: [string, string][] = [
  ['Switchboard', 'The default: cool grey with the patch-cable teal.'],
  ['Paper', 'Warm cream pages and fountain-pen indigo; easy on the eyes for long reads.'],
  ['Slate', 'Blue-grey polar night with frosted, quiet accents.'],
  ['High contrast', 'Black on white and white on black; heavier lines, AAA text.'],
  ['Solar', 'Sunbaked parchment by day, deep teal-navy by night, violet accent.'],
  ['Forest', 'Sage greys and pine green; late turns crimson so it never reads as green.'],
  ['Dusk', 'Lavender greys and a plum night sky, orchid accent.'],
  ['Graphite', 'Pencil-grey, no hue at all; colour only where it means something.'],
  ['Rose', 'Blush paper and raspberry; late stays brick-red so the two never blur.'],
  ['Ocean', 'Sea-glass blues by day, deep navy by night, a bright azure accent.']
];

test('Appearance is listed after Notifications', async () => {
  const w = await open();
  const names = await modal(w).getByRole('navigation', { name: 'Settings screens' }).getByRole('button').allTextContents();
  expect(names[names.indexOf('Notifications') + 1]).toBe('Appearance');
  await expect(modal(w).getByRole('button', { name: 'Appearance' })).toHaveAttribute('aria-current', 'page');
});

test('mode and palette write their settings and apply', async () => {
  const w = await open();
  const dark = pane(w).getByRole('button', { name: 'Dark', exact: true });
  await dark.click();
  await expect.poll(() => writes(w)).toContainEqual({ appearance: { mode: 'dark' } });
  await expect(dark).toHaveAttribute('aria-pressed', 'true');
  await expect(pane(w).getByRole('button', { name: 'Match system' })).toHaveAttribute('aria-pressed', 'false');

  await pane(w).locator('label.pcard', { has: w.locator('input[value="paper"]') }).click();
  await expect.poll(() => writes(w)).toContainEqual({ appearance: { palette: 'paper' } });
  await expect(pane(w).locator('input[name="palette"][value="paper"]')).toBeChecked();
  await w.emulateMedia({ colorScheme: null });
  await expect.poll(() => token(w, 'teal')).toBe('#85A1FE'); // Paper, dark
});

test('ten cards in order, with names, characters and Duplicate and edit', async () => {
  const w = await open();
  const radios = pane(w).locator('input[name="palette"]');
  expect(await radios.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(IDS);
  await expect(pane(w).locator('input[name="palette"][value="switchboard"]')).toBeChecked();
  for (const [i, [name, character]] of CARDS.entries()) {
    const card = pane(w).locator('.pcw').nth(i);
    await expect(card.locator('.pn')).toHaveText(new RegExp(`^${name}`));
    await expect(card.locator('.pd')).toHaveText(character);
    await expect(card.getByRole('button', { name: 'Duplicate and edit' })).toBeVisible();
  }
});

test('arrow keys move the choice and keep focus', async () => {
  const w = await open();
  const radio = (id: string) => pane(w).locator(`input[name="palette"][value="${id}"]`);
  // Marks the drawn radios, so a radio without the mark can only come from a redraw.
  const markStale = () => pane(w).locator('input[name="palette"]').evaluateAll((els) => els.forEach((e) => ((e as HTMLElement).dataset.stale = '1')));
  await radio('switchboard').focus();
  for (const id of ['paper', 'slate']) {
    await markStale();
    await w.keyboard.press('ArrowRight');
    await expect.poll(() => writes(w)).toContainEqual({ appearance: { palette: id } });
    await expect(pane(w).locator(`input[name="palette"][value="${id}"]:not([data-stale])`)).toBeChecked(); // redrawn from the Snapshot
    await expect(radio(id)).toBeFocused();
  }
});

test('the mark switch writes markFollowsAccent', async () => {
  const w = await open();
  const sw = pane(w).getByRole('switch', { name: 'Logo mark follows the accent' });
  await expect(sw).toBeChecked();
  await sw.click();
  await expect.poll(() => writes(w)).toContainEqual({ appearance: { markFollowsAccent: false } });
  await expect(sw).not.toBeChecked();
});

test('custom palettes are listed under Your palettes, and Delete asks first', async () => {
  const w = await open({
    palette: 'custom:night-shift',
    customPalettes: [{ id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: {}, dark: {}, overrides: { light: [], dark: [] } }]
  } as Partial<Settings['appearance']>);
  const card = pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') });
  await expect(card.locator('.pn')).toHaveText(/^Night shift/);
  await expect(card.locator('input')).toBeChecked();
  await expect(card.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(pane(w).getByRole('button', { name: 'New palette' })).toContainText('Starts as a copy of Night shift');

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toContainText('Delete “Night shift”?');
  expect(await writes(w)).toEqual([]);
  await card.getByRole('button', { name: 'Keep' }).click();
  await expect(card).not.toContainText('Delete “Night shift”?');
  expect(await writes(w)).toEqual([]);

  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => writes(w)).toContainEqual({ appearance: { customPalettes: [], palette: 'slate' } });
  await expect(pane(w).locator('input[value="slate"]')).toBeChecked();
  await expect(pane(w).locator('input[value="custom:night-shift"]')).toHaveCount(0);
});

test('deleting the palette in use, based on no built-in, chooses Switchboard', async () => {
  const w = await open({
    palette: 'custom:night-shift',
    customPalettes: [{ id: 'custom:night-shift', name: 'Night shift', basedOn: 'custom:paper-copy', light: {}, dark: {}, overrides: { light: [], dark: [] } }]
  } as Partial<Settings['appearance']>);
  const card = pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') });
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => writes(w)).toContainEqual({ appearance: { customPalettes: [], palette: 'switchboard' } });
  await expect(pane(w).locator('input[value="switchboard"]')).toBeChecked();
});

test('a custom name is drawn as text, never as markup', async () => {
  const name = '<img src=x onerror="document.title=1">';
  const w = await open({ customPalettes: [{ id: 'custom:x', name, basedOn: 'paper', light: {}, dark: {}, overrides: { light: [], dark: [] } }] } as Partial<Settings['appearance']>);
  await expect(pane(w).locator('.pcw', { has: w.locator('input[value="custom:x"]') }).locator('.pn')).toHaveText(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  await expect(pane(w).locator('img')).toHaveCount(0);
});

test('custom palette card, buttons and confirm text use correct class selectors', async () => {
  const w = await open({
    customPalettes: [
      { id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: {}, dark: {}, overrides: { light: [], dark: [] } },
      { id: 'custom:paper-copy', name: 'Paper copy', basedOn: 'paper', light: {}, dark: {}, overrides: { light: [], dark: [] } }
    ]
  } as Partial<Settings['appearance']>);
  const card = pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') });
  await expect(card.locator('.pcard')).toBeVisible();
  await expect(card.locator('.pacts')).toBeVisible();
  await card.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card.locator('.pask')).toContainText('Delete “Night shift”?');
});

test('clicking Appearance in settings sidebar leaves focus on sidebar item, not radio', async () => {
  const w = await open();
  const appearanceBtn = modal(w).getByRole('navigation', { name: 'Settings screens' }).getByRole('button', { name: 'Appearance' });
  await modal(w).getByRole('button', { name: 'All settings' }).click();
  await expect(pane(w).locator('.head .name')).toHaveText('All settings');
  await appearanceBtn.click();
  await expect(pane(w).locator('.head .name')).toHaveText('Appearance');
  await expect(appearanceBtn).toBeFocused();
});
