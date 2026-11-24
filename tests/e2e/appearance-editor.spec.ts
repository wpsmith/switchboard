// The palette editor under Settings → Appearance (colour palettes spec 5.9): duplicate, edit light and dark, the
// auto/override derived tokens, the AA and Too close checks, the live preview, Save/Revert/Delete, export and import.
// MOCK: FakeCore stands in for the real Core (see ./app.ts); its call log shows each updateSettings.
import { test, expect, type Page } from '@playwright/test';
import { fakeCalls, launchWithAppearance, patchSnapshot, type FakeApp } from './app';
import type { Ask, CustomPalette, Settings, Snapshot } from '../../src/shared/types';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

const modal = (w: Page) => w.getByRole('dialog', { name: 'Settings' });
const pane = (w: Page) => modal(w).locator('.spane');
const heading = (w: Page) => pane(w).locator(':scope > .head .name');
const writes = async (w: Page) => (await fakeCalls(w)).filter((c) => c.method === 'updateSettings').map((c) => c.args[0] as { appearance: Partial<Settings['appearance']> });
const hex = (w: Page, t: string) => pane(w).getByRole('textbox', { name: `--${t} hex`, exact: true });
const row = (w: Page, t: string) => pane(w).locator(`.eg [data-row="${t}"]`);
const preview = (w: Page, t: string) => pane(w).locator('.pwin').evaluate((el, t) => (el as HTMLElement).style.getPropertyValue(`--${t}`), t);
const btn = (w: Page, name: string) => pane(w).locator('.efoot').getByRole('button', { name, exact: true });
const msg = (w: Page) => pane(w).locator('.efoot .msg').last();

const NIGHT: CustomPalette = { id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: {}, dark: {}, overrides: { light: [], dark: [] } };

async function open(a: Partial<Settings['appearance']> = {}): Promise<Page> {
  f = await launchWithAppearance(a);
  const w = f.window;
  await expect(w.locator('.main .head .name')).not.toBeEmpty();
  await w.evaluate(() => (window as unknown as { inbox: { executeCommand(id: string, args: unknown): Promise<unknown> } }).inbox.executeCommand('settings.open', { screen: 'appearance' }));
  await expect(heading(w)).toHaveText('Appearance');
  return w;
}

/** Opens the Appearance screen and duplicates Paper. */
async function paperCopy(): Promise<Page> {
  const w = await open();
  await pane(w).locator('.pcw', { has: w.locator('input[value="paper"]') }).getByRole('button', { name: 'Duplicate and edit' }).click();
  await expect(heading(w)).toHaveText('New palette');
  return w;
}

const saved = async (w: Page) => {
  const last = (await writes(w)).at(-1)!;
  return last.appearance.customPalettes!.find((c) => c.id === 'custom:paper-copy')!;
};

test('duplicate, edit the accent, save and use', async () => {
  const w = await paperCopy();
  await expect(pane(w).getByLabel('Name')).toHaveValue('Paper copy');
  await expect(pane(w)).toContainText('Based on Paper');
  const before = await row(w, 'teal-soft').locator('[data-hexv]').textContent();

  await hex(w, 'teal').fill('#3355AA');
  await expect.poll(() => preview(w, 'teal')).toBe('#3355AA');
  await expect(row(w, 'teal-soft')).toContainText('auto');
  await expect(row(w, 'teal-soft').locator('[data-hexv]')).not.toHaveText(before!);

  await btn(w, 'Save and use').click();
  await expect.poll(async () => (await writes(w)).length).toBe(1);
  const [wrote] = await writes(w);
  expect(wrote.appearance.palette).toBe('custom:paper-copy');
  expect(wrote.appearance.customPalettes).toContainEqual(expect.objectContaining({ id: 'custom:paper-copy', name: 'Paper copy', basedOn: 'paper', light: expect.objectContaining({ teal: '#3355AA' }) }));
  await expect(msg(w)).toHaveText('Saved. It is the palette in use now.');
  await expect(btn(w, 'Save')).toBeVisible();
  await expect(heading(w)).toHaveText('Edit palette');
});

test('light and dark are edited separately', async () => {
  const w = await paperCopy();
  await pane(w).getByRole('group', { name: 'Edit which mode' }).getByRole('button', { name: 'Dark' }).click();
  await expect(pane(w).locator('.eprev')).toContainText('Live preview, dark');
  await expect(hex(w, 'ink')).toHaveValue('#F1E4D9'); // Paper, dark
  await hex(w, 'ink').fill('#EEEEEE');
  await expect.poll(() => preview(w, 'ink')).toBe('#EEEEEE');
  await btn(w, 'Save and use').click();
  await expect.poll(async () => (await writes(w)).length).toBe(1);
  const c = await saved(w);
  expect(c.light.ink).toBe('#272017'); // Paper, light: unchanged
  expect(c.dark.ink).toBe('#EEEEEE');
});

test('a failing pair warns, and saving still works', async () => {
  const w = await paperCopy();
  await expect(pane(w).locator('.esum')).toContainText('✓ All 14 text pairs pass AA (4.5:1) in light.');
  await hex(w, 'ink-3').fill('#AAAAAA');
  const warn = pane(w).locator('.esum .warn', { hasText: 'below AA' }).first();
  await expect(warn).toContainText(/text pairs? below AA/);
  await expect(warn).toContainText('You can still save.');
  await expect(pane(w).locator('.eg [data-cc="ink-3"]')).toContainText('✗ below AA');
  await expect(btn(w, 'Save and use')).toBeEnabled();
  await btn(w, 'Save and use').click();
  await expect.poll(async () => (await writes(w)).length).toBe(1);
  expect((await saved(w)).light['ink-3']).toBe('#AAAAAA');
});

test('too close warns', async () => {
  const w = await paperCopy();
  await expect(pane(w).locator('.esum')).not.toContainText('Too close');
  await hex(w, 'wait').fill('#4B66B6'); // Paper's light accent
  const warn = pane(w).locator('.esum .warn', { hasText: 'Too close' });
  await expect(warn).toContainText('The accent and waiting may look alike with typical vision');
  await expect(warn).toContainText('Waiting and late still differ by label and clock, and you can still save.');
});

test('the draft survives a Snapshot redraw', async () => {
  const w = await paperCopy();
  await pane(w).getByLabel('Name').fill('Night shift');
  const field = hex(w, 'teal');
  await field.fill('');
  await field.pressSequentially('#3355A');
  type Spy = { inbox: { getSnapshot(): Promise<Snapshot>; onSnapshot(cb: (s: Snapshot) => void): void }; asksSeen?: number };
  const s = await w.evaluate(() => (window as unknown as Spy).inbox.getSnapshot());
  // Counts the Snapshots the window takes; this listener runs after the app's, so the redraw has happened.
  await w.evaluate(() => (window as unknown as Spy).inbox.onSnapshot((x) => ((window as unknown as Spy).asksSeen = x.asks.length)));
  const ask: Ask = { ...s.asks[0], id: 'k-new', since: Date.now() };
  await patchSnapshot(f!.app, { asks: [...s.asks, ask] });
  await expect.poll(() => w.evaluate(() => (window as unknown as Spy).asksSeen)).toBe(s.asks.length + 1);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('#3355A');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(pane(w).getByLabel('Name')).toHaveValue('Night shift');
  await field.press('A');
  await expect.poll(() => preview(w, 'teal')).toBe('#3355AA');
});

test('override and back to auto', async () => {
  const w = await paperCopy();
  await row(w, 'teal-soft').getByRole('button', { name: /^Override/ }).click();
  const soft = hex(w, 'teal-soft');
  await expect(soft).toBeFocused();
  await soft.fill('#ABCDEF');
  await hex(w, 'teal').fill('#3355AA');
  await expect.poll(() => preview(w, 'teal')).toBe('#3355AA');
  await expect(soft).toHaveValue('#ABCDEF');
  expect(await preview(w, 'teal-soft')).toBe('#ABCDEF');

  await row(w, 'teal-soft').getByRole('button', { name: /^Back to auto/ }).click();
  await expect(row(w, 'teal-soft')).toContainText('auto');
  const v = await row(w, 'teal-soft').locator('[data-hexv]').textContent();
  expect(v).not.toBe('#ABCDEF');
  expect(v).not.toBe('#E7EEFF'); // Paper's: recomputed from the new accent
  expect(await preview(w, 'teal-soft')).toBe(v);
});

test('revert', async () => {
  const w = await paperCopy();
  await expect(btn(w, 'Revert')).toBeDisabled();
  await hex(w, 'teal').fill('#3355AA');
  await expect(btn(w, 'Revert')).toBeEnabled();
  await btn(w, 'Revert').click();
  await expect(msg(w)).toHaveText('Back to where you started.');
  await expect(btn(w, 'Revert')).toBeDisabled();
  await expect(hex(w, 'teal')).toHaveValue('#4B66B6');
  expect(await preview(w, 'teal')).toBe('#4B66B6');
});

test('deleting the palette in use from the editor', async () => {
  const w = await open({ palette: 'custom:night-shift', customPalettes: [NIGHT] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(heading(w)).toHaveText('Edit palette');
  await expect(pane(w).getByLabel('Name')).toHaveValue('Night shift');
  await expect(btn(w, 'Save')).toBeVisible();
  await btn(w, 'Delete').click();
  await expect(pane(w).locator('.efoot')).toContainText('Delete “Night shift”?');
  expect(await writes(w)).toEqual([]);
  await btn(w, 'Keep').click();
  await expect(pane(w).locator('.efoot')).not.toContainText('Delete “Night shift”?');
  await btn(w, 'Delete').click();
  await btn(w, 'Delete').click();
  await expect.poll(() => writes(w)).toEqual([{ appearance: { customPalettes: [], palette: 'slate' } }]);
  await expect(heading(w)).toHaveText('Appearance');
  await expect(pane(w).locator('input[value="slate"]')).toBeChecked();
});

test('Advanced lists every token', async () => {
  const w = await paperCopy();
  const adv = pane(w).locator('details.adv');
  await expect(adv.locator('summary')).toHaveText('Advanced: every token (59)');
  await expect(adv.locator('.list > *')).toHaveCount(59);
  await adv.locator('summary').click();
  await expect(adv.getByRole('textbox', { name: '--shadow', exact: true })).toHaveValue('rgba(20,30,45,.45)');
});

test('export and import', async () => {
  const w = await paperCopy();
  await hex(w, 'teal').fill('#3355AA');
  await btn(w, 'Export JSON').click();
  const box = pane(w).getByRole('textbox', { name: 'Exported JSON' });
  const entry = JSON.parse(await box.inputValue()) as CustomPalette;
  expect(entry).toMatchObject({ id: 'custom:paper-copy', name: 'Paper copy', basedOn: 'paper', overrides: { light: [], dark: [] } });
  expect(entry.light.teal).toBe('#3355AA');
  expect(Object.keys(entry.light)).toHaveLength(59);
  expect(Object.keys(entry.dark)).toHaveLength(59);
  const link = pane(w).getByRole('link', { name: 'Download paper-copy.json' });
  await expect(link).toHaveAttribute('download', 'paper-copy.json');

  // The link starts a download (main shows the save dialog; here the download is cancelled before it does).
  await f!.app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { downloads: string[] };
    g.downloads = [];
    BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (e, item) => {
      g.downloads.push(item.getFilename());
      e.preventDefault();
    });
  });
  await link.click();
  await expect.poll(() => f!.app.evaluate(() => (globalThis as unknown as { downloads: string[] }).downloads)).toEqual(['paper-copy.json']);

  await btn(w, 'Import JSON').click();
  await expect(box).toHaveCount(0);
  await pane(w).getByRole('textbox', { name: 'JSON to import' }).fill('{"name":"Imported palette","basedOn":"ocean","light":{"teal":"#123456"}}');
  await btn(w, 'Import').click();
  await expect(msg(w)).toHaveText('Imported “Imported palette”. Save to keep it.');
  await expect(pane(w).getByLabel('Name')).toHaveValue('Imported palette');
  await expect(pane(w)).toContainText('Based on Ocean');
  expect(await preview(w, 'teal')).toBe('#123456');
  await expect(hex(w, 'teal')).toHaveValue('#123456');
  expect(await writes(w)).toEqual([]);
});

test('a bad import says why and changes nothing', async () => {
  const w = await paperCopy();
  await btn(w, 'Import JSON').click();
  await pane(w).getByRole('textbox', { name: 'JSON to import' }).fill('{"name": 1');
  await btn(w, 'Import').click();
  await expect(msg(w)).toContainText("That isn't valid JSON:");
  await expect(pane(w).getByLabel('Name')).toHaveValue('Paper copy');
  await expect(pane(w).getByRole('textbox', { name: 'JSON to import' })).toBeVisible();
});

test('Import JSON… from the Appearance screen opens a new palette with the import box', async () => {
  const w = await open();
  await pane(w).getByRole('button', { name: 'Import JSON…' }).click();
  await expect(heading(w)).toHaveText('New palette');
  await expect(pane(w).getByLabel('Name')).toHaveValue('Imported palette');
  await expect(pane(w).getByRole('textbox', { name: 'JSON to import' })).toBeVisible();
  await expect(pane(w).getByLabel('JSON file')).toHaveAttribute('accept', /\.json/);
});

test('Back discards the draft', async () => {
  const w = await paperCopy();
  await hex(w, 'teal').fill('#3355AA');
  await pane(w).getByRole('button', { name: '‹ Appearance' }).click();
  await expect(heading(w)).toHaveText('Appearance');
  expect(await writes(w)).toEqual([]);
  await pane(w).locator('.pcw', { has: w.locator('input[value="paper"]') }).getByRole('button', { name: 'Duplicate and edit' }).click();
  await expect(hex(w, 'teal')).toHaveValue('#4B66B6');
});

test('a custom name is drawn as text, never as markup', async () => {
  const name = '<img src=x onerror="document.title=1">';
  const w = await open({ customPalettes: [{ ...NIGHT, name }] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(pane(w).getByLabel('Name')).toHaveValue(name);
  await btn(w, 'Delete').click();
  await expect(pane(w).locator('.efoot')).toContainText(`Delete “${name}”?`);
  await expect(pane(w).locator('img')).toHaveCount(0);
});

test('an import whose id matches a saved palette edits that one: Save, and Revert goes to its saved version', async () => {
  const w = await open({ customPalettes: [NIGHT] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="paper"]') }).getByRole('button', { name: 'Duplicate and edit' }).click();
  await btn(w, 'Import JSON').click();
  await pane(w).getByRole('textbox', { name: 'JSON to import' }).fill('{"id":"custom:night-shift","name":"Night shift","basedOn":"slate","light":{"teal":"#123456"}}');
  await btn(w, 'Import').click();
  await expect(heading(w)).toHaveText('Edit palette');
  await expect(btn(w, 'Save')).toBeVisible();
  await expect(btn(w, 'Delete')).toBeVisible();
  await expect(btn(w, 'Revert')).toBeEnabled();
  await btn(w, 'Revert').click();
  await expect(msg(w)).toHaveText('Back to the saved version.');
  await expect(hex(w, 'teal')).toHaveValue('#39718F'); // Night shift as saved: Slate's accent
  await expect(btn(w, 'Revert')).toBeDisabled();
});

test('Save and use writes once, however fast it is clicked', async () => {
  const w = await paperCopy();
  await btn(w, 'Save and use').dblclick();
  await expect(msg(w)).toHaveText('Saved. It is the palette in use now.');
  const all = await writes(w);
  expect(all).toHaveLength(1);
  expect(all[0].appearance.customPalettes!.map((c) => c.id)).toEqual(['custom:paper-copy']);
});

test('a custom palette based on no built-in is based on Switchboard', async () => {
  const w = await open({ customPalettes: [{ ...NIGHT, basedOn: 'nonsense' }] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(pane(w)).toContainText('Based on Switchboard');
  await btn(w, 'Export JSON').click();
  expect((JSON.parse(await pane(w).getByRole('textbox', { name: 'Exported JSON' }).inputValue()) as CustomPalette).basedOn).toBe('switchboard');
});

test('Back from editor focuses the checked palette radio', async () => {
  const w = await open({ palette: 'custom:night-shift', customPalettes: [NIGHT] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(pane(w).locator('.pedh .name')).toContainText('Edit palette');
  await pane(w).getByRole('button', { name: '‹ Appearance' }).click();
  await expect(heading(w)).toHaveText('Appearance');
  await expect(pane(w).locator('input[name="palette"]:checked')).toBeFocused();
});

test('Delete in editor focuses the checked palette radio', async () => {
  const w = await open({ palette: 'custom:night-shift', customPalettes: [NIGHT] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(pane(w).locator('.pedh .name')).toContainText('Edit palette');
  await btn(w, 'Delete').click();
  await btn(w, 'Delete').click();
  await expect(heading(w)).toHaveText('Appearance');
  await expect(pane(w).locator('input[name="palette"]:checked')).toBeFocused();
});

test('after Save then import unmatched, Revert shows the stored version', async () => {
  const w = await open({ palette: 'custom:night-shift', customPalettes: [NIGHT] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:night-shift"]') }).getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(pane(w).locator('.pedh .name')).toContainText('Edit palette');

  // Change the accent and save
  const tealInput = pane(w).locator('input[type="color"][data-tok="teal"]').first();
  await tealInput.fill('#FF0000');
  await btn(w, 'Save').click();
  await expect(msg(w)).toContainText('Saved');

  // Import JSON with unmatched id
  await btn(w, 'Import JSON').click();
  const importBox = pane(w).getByRole('textbox', { name: 'JSON to import' });
  await importBox.fill(JSON.stringify({ id: 'custom:other', name: 'Other', light: { teal: '#00FF00' }, dark: {} }));
  await btn(w, 'Import').click();
  await expect(msg(w)).toContainText('Imported');

  // Revert should show the stored (saved) version
  await btn(w, 'Revert').click();
  await expect(msg(w)).toContainText('Back to the saved version.');
  await expect(btn(w, 'Save')).toContainText('Save');
  expect(await tealInput.inputValue()).toBe('#ff0000');
});

test('stored palette with invalid token value uses base palette value after import+Revert', async () => {
  // Set up a stored palette with an invalid token value (attempting CSS injection)
  const invalidPalette: CustomPalette = {
    id: 'custom:invalid-tokens',
    name: 'Invalid palette',
    basedOn: 'slate',
    light: { teal: 'red;}body{display:none' },  // Invalid: tries to escape CSS
    dark: {},
    overrides: { light: [], dark: [] }
  };
  const w = await open({ palette: 'custom:invalid-tokens', customPalettes: [invalidPalette] });
  await pane(w).locator('.pcw', { has: w.locator('input[value="custom:invalid-tokens"]') }).getByRole('button', { name: 'Edit', exact: true }).click();

  // The editor should show the base palette's value (Slate's teal), not the invalid one
  const baseTeal = '#39718F'; // Slate's light teal
  expect(await preview(w, 'teal')).toBe(baseTeal);
  await expect(hex(w, 'teal')).toHaveValue(baseTeal);

  // Change and save
  await hex(w, 'teal').fill('#111111');
  await btn(w, 'Save').click();
  await expect(msg(w)).toContainText('Saved');

  // Import JSON with unmatched id
  await btn(w, 'Import JSON').click();
  await pane(w).getByRole('textbox', { name: 'JSON to import' }).fill(JSON.stringify({ id: 'custom:other', name: 'Other', light: { teal: '#00FF00' }, dark: {} }));
  await btn(w, 'Import').click();
  await expect(msg(w)).toContainText('Imported');

  // Revert should show the validated stored version (with base value, not invalid)
  await btn(w, 'Revert').click();
  await expect(msg(w)).toContainText('Back to the saved version.');
  expect(await preview(w, 'teal')).toBe('#111111'); // The saved valid value
  await expect(hex(w, 'teal')).toHaveValue('#111111');
});
