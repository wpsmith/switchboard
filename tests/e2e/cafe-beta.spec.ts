// Settings → Beta: The Café switch, its group (scene, sounds, archived count, your character slot, and About the
// art), and "Beta features may change or go away." The group shows only when the switch is on. MOCK: FakeCore (the e2e
// Core; see ./app.ts). No Testcontainers: nothing external.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { DEFAULT_SETTINGS } from '../../src/shared/defaults';
import { launchHome, type FakeApp } from './home-fixture';
import { openSettings, fakeCalls } from './app';

let f: FakeApp | undefined;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
});

test('Settings → Beta: The Café switch writes beta.cafe, and the group shows only while it is on', async () => {
  f = await launchHome();
  const w = f.window;
  await openSettings(w, 'Beta');
  const sw = w.getByRole('switch', { name: 'The Café' });
  await expect(sw).not.toBeChecked();
  await expect(w.getByText('Beta features may change or go away.')).toBeVisible();
  await expect(w.locator('.beta-cafe')).toBeHidden();

  // Beta tag is styled: narrow width and teal background
  const tag = w.locator('.beta-tag');
  const box = await tag.boundingBox();
  expect(box!.width).toBeLessThan(80);
  const bgColor = await tag.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bgColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(bgColor).not.toBe('transparent');

  await sw.check();
  expect((await fakeCalls(w)).filter((c) => c.method === 'updateSettings').at(-1)!.args[0]).toEqual({ beta: { cafe: true } });
  await expect(w.getByText('Scene: Corner Café')).toBeVisible();
  await w.getByRole('spinbutton', { name: 'Archived agents outside' }).fill('0');
  // last updateSettings is { beta: { cafeArchivedShown: 0 } }
  const calls = await fakeCalls(w);
  const lastUpdate = calls.filter((c) => c.method === 'updateSettings').at(-1)!.args[0] as { beta?: { cafeArchivedShown?: number } };
  expect(lastUpdate.beta?.cafeArchivedShown).toBe(0);

  // Sounds switch writes { beta: { cafeSounds: true } } (sounds off by default, clicking turns them on)
  await w.getByRole('switch', { name: 'Sounds' }).click();
  const soundCalls = await fakeCalls(w);
  const soundUpdate = soundCalls.filter((c) => c.method === 'updateSettings').at(-1)!.args[0] as { beta?: { cafeSounds?: boolean } };
  expect(soundUpdate.beta?.cafeSounds).toBe(true);

  await w.getByRole('button', { name: 'About the art' }).click();
  await expect(w.getByRole('region', { name: 'About the art' }).getByRole('link', { name: /Furniture Kit/ })).toBeVisible();
});

test('settings.open { screen: "beta" } opens it, between Appearance and Keyboard shortcuts', async () => {
  f = await launchHome();
  const w = f.window;
  await w.evaluate(() => window.inbox.executeCommand('settings.open', { screen: 'beta' }));
  const modal = w.getByRole('dialog', { name: 'Settings' });
  await expect(modal).toBeVisible();
  await expect(modal.locator('.spane .head .name')).toHaveText('Beta');

  // Check order: Beta is between Appearance and Keyboard shortcuts
  const nav = modal.getByRole('navigation', { name: 'Settings screens' });
  const buttons = await nav.getByRole('button').allTextContents();
  const appearanceIdx = buttons.indexOf('Appearance');
  const betaIdx = buttons.indexOf('Beta');
  const keysIdx = buttons.indexOf('Keyboard shortcuts');
  expect(appearanceIdx).toBeGreaterThan(-1);
  expect(betaIdx).toBeGreaterThan(appearanceIdx);
  expect(keysIdx).toBeGreaterThan(betaIdx);
});

test('All settings lists the nine beta.* settings under Beta', async () => {
  f = await launchHome();
  const w = f.window;
  await openSettings(w, 'All settings');
  const beta = w.locator('section').filter({ has: w.locator('h4', { hasText: 'Beta' }) });
  await expect(beta).toBeVisible();

  // Nine beta.* settings
  const rows = beta.locator('.arow');
  await expect(rows).toHaveCount(9);

  // Check for key settings
  await expect(beta.getByText(/Show The Café/)).toBeVisible();
  await expect(beta.getByText(/The Café's scene/)).toBeVisible();
  await expect(beta.getByText(/How many archived agents/)).toBeVisible();
  await expect(beta.getByText(/The Café's sounds/)).toBeVisible();
});

// ---------- Your character (T2.6, DA12, D6/D14, R11) ----------

type Player = { model: string; colours: Record<string, string>; accessories: string[]; wheelchair: boolean };
/** The fixture spreads `settings` shallowly, so beta goes in whole. */
const withPlayer = (cafePlayer?: Player) => ({ settings: { beta: { ...DEFAULT_SETTINGS.beta, cafe: true, ...(cafePlayer && { cafePlayer }) } } });
const playerWrites = async (w: Page) =>
  (await fakeCalls(w)).filter((c) => c.method === 'updateSettings' && (c.args[0] as { beta?: object }).beta && 'cafePlayer' in (c.args[0] as { beta: object }).beta).map((c) => c.args[0]);
/** The group, once its lazy modules landed and the form drew. */
async function character(w: Page): Promise<Locator> {
  const g = w.getByRole('region', { name: 'Your character' });
  await expect(g.getByRole('combobox', { name: 'Model' })).toBeVisible({ timeout: 15_000 });
  return g;
}

test('picks write nothing until Save; Save writes one full patch', async () => {
  f = await launchHome();
  const w = f.window;
  await openSettings(w, 'Beta');
  await w.getByRole('switch', { name: 'The Café' }).check(); // turned on after boot: the lazy load still lands
  const g = await character(w);
  const save = g.getByRole('button', { name: 'Save' }), status = g.getByRole('status');
  await expect(save).toBeDisabled();
  await expect(status).toHaveText('');

  await g.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Lena: top bun, tee and skirt' });
  await g.getByRole('radio', { name: 'Hair: auburn' }).check();
  await g.getByRole('checkbox', { name: 'Glasses', exact: true }).check();
  await g.getByRole('checkbox', { name: /Wheelchair/ }).check();
  await expect(status).toHaveText('Unsaved changes');
  expect(await playerWrites(w)).toEqual([]);

  await save.click();
  await expect(status).toHaveText('Saved');
  await expect(save).toBeDisabled();
  expect(await playerWrites(w)).toEqual([{ beta: { cafePlayer: { model: 'female-c', colours: { hair: '#8C3B2E' }, accessories: ['glasses'], wheelchair: true } } }]);
  // the Snapshot that followed redrew the screen; the form kept its picks
  await expect(g.getByRole('radio', { name: 'Hair: auburn' })).toBeChecked();
  await expect(status).toHaveText('Saved');
});

test('a colour dropped since the last save is sent as null', async () => {
  f = await launchHome(withPlayer({ model: 'female-c', colours: { hair: '#8C3B2E', top: '#2F8A82' }, accessories: [], wheelchair: false }));
  const w = f.window;
  await openSettings(w, 'Beta'); // on at boot
  const g = await character(w);
  const save = g.getByRole('button', { name: 'Save' }), status = g.getByRole('status');
  await expect(g.getByRole('radio', { name: 'Hair: auburn' })).toBeChecked();
  await expect(g.getByRole('radio', { name: 'Top: teal' })).toBeChecked();
  await expect(save).toBeDisabled();

  // Dirty is the form against what's saved, not a record of edits: back to the saved pick is clean again
  await g.getByRole('radio', { name: 'Top: sage' }).check();
  await expect(status).toHaveText('Unsaved changes');
  await g.getByRole('radio', { name: 'Top: teal' }).check();
  await expect(status).toHaveText('');
  await expect(save).toBeDisabled();

  await g.getByRole('radio', { name: 'Top: as the model comes' }).check();
  await expect(save).toBeEnabled();
  await save.click();
  expect(await playerWrites(w)).toEqual([{ beta: { cafePlayer: { model: 'female-c', colours: { hair: '#8C3B2E', top: null }, accessories: [], wheelchair: false } } }]);
  await expect(status).toHaveText('Saved');
  await expect(g.getByRole('radio', { name: 'Top: as the model comes' })).toBeChecked();
});

test('a regular’s exact look is refused, naming the regular', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);
  const save = g.getByRole('button', { name: 'Save' }), status = g.getByRole('status');
  await g.getByRole('combobox', { name: 'Model' }).selectOption('male-e');
  await g.getByRole('radio', { name: 'Top: mustard' }).check();
  await g.getByRole('radio', { name: 'Hair: black' }).check();
  await expect(status).toHaveText('Unsaved changes');
  await expect(save).toBeEnabled();
  await g.getByRole('radio', { name: 'Skin: tone 3' }).check(); // Theo: male-e, mustard, black, tone 3
  await expect(status).toHaveText("That's Theo's look; change a colour");
  await expect(save).toBeDisabled();
  await save.click({ force: true });
  expect(await playerWrites(w)).toEqual([]);

  await g.getByRole('radio', { name: 'Skin: tone 4' }).check();
  await expect(status).toHaveText('Unsaved changes');
  await expect(save).toBeEnabled();
});

test('Reset returns the form to the theme’s player, unsaved; Save then writes model, colours, accessories and wheelchair as null', async () => {
  f = await launchHome(withPlayer({ model: 'female-c', colours: { hair: '#8C3B2E' }, accessories: ['glasses'], wheelchair: true }));
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);
  const status = g.getByRole('status');
  await expect(g.getByRole('combobox', { name: 'Model' })).toHaveValue('female-c');
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).toBeChecked();

  await g.getByRole('button', { name: 'Reset' }).click();
  // the theme's player: male-d, dark brown hair, no accessory, walking
  await expect(g.getByRole('combobox', { name: 'Model' })).toHaveValue('male-d');
  await expect(g.getByRole('radio', { name: 'Hair: dark brown' })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'None' })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: /Wheelchair/ })).not.toBeChecked();
  await expect(status).toHaveText('Unsaved changes');
  expect(await playerWrites(w)).toEqual([]);

  await g.getByRole('button', { name: 'Save' }).click();
  expect(await playerWrites(w)).toEqual([{ beta: { cafePlayer: { model: null, colours: null, accessories: null, wheelchair: null } } }]);
  await expect(status).toHaveText('Saved');
  await expect(g.getByRole('button', { name: 'Save' })).toBeDisabled();
});

test('DA12: a Model select, a fieldset per part with "as the model comes" first, the Wheelchair checkbox, the Accessory radios, and Reset and Save with a status line (D6)', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);
  const model = g.getByRole('combobox', { name: 'Model' });
  const labels = await model.locator('option').allTextContents();
  expect(labels).toHaveLength(13);
  expect(labels[0]).toBe('Hazel: bun, purple top');
  expect(labels[12]).toBe('Jo: hard hat, overalls');
  await expect(model).toHaveValue('male-d'); // nothing saved: the theme's own player

  for (const part of ['Hair', 'Skin', 'Top', 'Bottom', 'Shoes']) {
    const set = g.getByRole('group', { name: part, exact: true });
    await expect(set.getByRole('radio').first()).toHaveAccessibleName(`${part}: as the model comes`);
  }
  await expect(g.getByRole('group', { name: 'Top', exact: true })).toContainText('On this model: the tie.');
  await expect(g.getByRole('group', { name: 'Bottom', exact: true })).toContainText('Fixed on this model.');
  await expect(g.getByRole('radio', { name: 'Bottom: as the model comes' })).toBeDisabled();
  await expect(g.getByRole('radio', { name: 'Hair: auburn' })).toBeEnabled();
  // Hazel has no hair to colour, and a bottom
  await model.selectOption('female-a');
  await expect(g.getByRole('group', { name: 'Hair', exact: true })).toContainText('Fixed on this model.');
  await expect(g.getByRole('radio', { name: 'Hair: auburn' })).toBeDisabled();
  await expect(g.getByRole('radio', { name: 'Bottom: plum' })).toBeEnabled();
  await expect(g.getByRole('radio', { name: 'Bottom: as the model comes' })).toBeChecked(); // a new model starts as it comes

  await expect(g.getByRole('checkbox', { name: /Wheelchair/ })).toBeVisible();
  await expect(g.getByText('You roll instead of walking, and sit in your chair.')).toBeVisible();
  const acc = g.getByRole('group', { name: 'Accessories' });
  expect(await acc.getByRole('checkbox').evaluateAll((rs) => rs.map((r) => r.parentElement!.textContent!.trim()))).toEqual(['None', 'Glasses', 'Sunglasses', 'Hearing aid']);
  await expect(acc).toContainText('Glasses or sunglasses, and a hearing aid with either.');
  await expect(g.getByRole('button', { name: 'Reset' })).toBeVisible();
  await expect(g.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(g.getByRole('status')).toHaveText('Unsaved changes');
  await expect(g.getByRole('img', { name: 'Preview of your character' })).toBeVisible();
});

test('the preview renders only while Settings is open and visible', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  const renderers = () => w.evaluate(() => (window as unknown as { cafeRenderers?: number }).cafeRenderers ?? 0);
  // Count the preview's frames: each one is a drawImage onto its canvas
  await w.evaluate(() => {
    const g = window as unknown as { pcDraws: number };
    g.pcDraws = 0;
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...a: unknown[]) {
      if (this.canvas.closest('.pc-prev')) g.pcDraws++;
      return (draw as (...x: unknown[]) => void).apply(this, a);
    } as typeof draw;
  });
  const draws = () => w.evaluate(() => (window as unknown as { pcDraws: number }).pcDraws);
  expect(await renderers()).toBe(0);
  await openSettings(w, 'Beta');
  await character(w);
  await expect.poll(renderers).toBe(1);
  await expect.poll(draws, { timeout: 15_000 }).toBeGreaterThan(2); // the model loaded and it's cycling

  // Hidden: no frames (R14: visibilityState is overridden, as the pause e2e does)
  const setVisible = (v: boolean) =>
    w.evaluate((v) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, v);
  await setVisible(false);
  await w.waitForTimeout(100);
  const still = await draws();
  await w.waitForTimeout(400);
  expect(await draws()).toBe(still);
  await setVisible(true);
  await expect.poll(draws).toBeGreaterThan(still);

  // Another screen, closing Settings, and the switch going off each dispose the renderer
  await openSettings(w, 'Appearance');
  await expect.poll(renderers).toBe(0);
  await openSettings(w, 'Beta');
  await character(w);
  await expect.poll(renderers).toBe(1);
  await w.keyboard.press('Escape');
  await expect(w.getByRole('dialog', { name: 'Settings' })).toBeHidden();
  await expect.poll(renderers).toBe(0);
  const after = await draws();
  await w.waitForTimeout(300);
  expect(await draws()).toBe(after);
  await openSettings(w, 'Beta');
  await character(w);
  await expect.poll(renderers).toBe(1);
  await w.getByRole('switch', { name: 'The Café' }).uncheck();
  await expect.poll(renderers).toBe(0);
  await expect(w.getByRole('region', { name: 'Your character' })).toHaveCount(0);
});

test('multiple accessories: glasses and hearing aid can be worn together', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);
  const save = g.getByRole('button', { name: 'Save' });

  await g.getByRole('checkbox', { name: 'Glasses', exact: true }).check();
  await g.getByRole('checkbox', { name: 'Hearing aid' }).check();
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Hearing aid' })).toBeChecked();
  await expect(g.locator('.pc-prev .cap')).toContainText('Glasses');
  await expect(g.locator('.pc-prev .cap')).toContainText('Hearing aid');

  await save.click();
  const writes = await playerWrites(w);
  expect(writes[0].beta.cafePlayer.accessories).toEqual(['glasses', 'hearing']);
});

test('multiple accessories: glasses and sunglasses are mutually exclusive', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);

  await g.getByRole('checkbox', { name: 'Glasses', exact: true }).check();
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).toBeChecked();

  await g.getByRole('checkbox', { name: 'Sunglasses' }).check();
  await expect(g.getByRole('checkbox', { name: 'Sunglasses' })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).not.toBeChecked();
});

test('multiple accessories: None clears all other accessories', async () => {
  f = await launchHome(withPlayer({ model: 'male-d', colours: {}, accessories: ['glasses', 'hearing'], wheelchair: false }));
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);

  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Hearing aid' })).toBeChecked();

  await g.getByRole('checkbox', { name: 'None' }).check();
  await expect(g.getByRole('checkbox', { name: 'None' })).toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).not.toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Hearing aid' })).not.toBeChecked();
});

test('multiple accessories: selecting any accessory clears None', async () => {
  f = await launchHome(withPlayer());
  const w = f.window;
  await openSettings(w, 'Beta');
  const g = await character(w);

  await expect(g.getByRole('checkbox', { name: 'None' })).toBeChecked();

  await g.getByRole('checkbox', { name: 'Glasses', exact: true }).check();
  await expect(g.getByRole('checkbox', { name: 'None' })).not.toBeChecked();
  await expect(g.getByRole('checkbox', { name: 'Glasses', exact: true })).toBeChecked();
});
