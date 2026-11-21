// Removing agents (spec 6.11, Task G5): swipe left, the header trash button, the Trash section and ⌘Z, on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; it flags the session as Core does. That nothing under ~/.claude
// is touched is covered by the core unit test ("removing agents"), which runs the real Core on a temp projects dir.
import { test, expect } from '@playwright/test';
import { launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const SONG = '5e550005-0000-4000-8000-000000000005';
let f: FakeApp;

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const callsOf = async (method: string) => (await calls()).filter((c) => c.method === method);
const row = (name: string) => f.window.locator('.side .item.compact[data-go]').filter({ has: f.window.locator('.name', { hasText: new RegExp(`^${name}$`) }) });
const trashBtn = (name: string) => f.window.getByRole('button', { name: `Remove ${name}`, exact: true });
const trashHead = () => f.window.locator('.side .grp[data-sec="trash"]');
const note = () => f.window.locator('.side [role="status"]', { hasText: 'Removed' });

/** A two-finger trackpad swipe over the row: horizontal wheel deltas. Positive deltaX is a swipe to the left. */
async function wheelSwipe(name: string, dx: number): Promise<void> {
  await row(name).scrollIntoViewIfNeeded();
  const b = (await row(name).boundingBox())!;
  await f.window.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  for (let i = 0; i < 4; i++) await f.window.mouse.wheel(dx / 4, 0);
}

/** A mouse drag across the row, `dx` px (negative is left). */
async function drag(name: string, dx: number): Promise<void> {
  await row(name).scrollIntoViewIfNeeded();
  const b = (await row(name).boundingBox())!;
  const y = b.y + b.height / 2, x = b.x + b.width / 2;
  await f.window.mouse.move(x, y);
  await f.window.mouse.down();
  await f.window.mouse.move(x + dx, y, { steps: 6 });
  await f.window.mouse.up();
}

test.beforeEach(async () => {
  f = await launchFake();
  await expect(f.window.locator('.head .name')).not.toBeEmpty();
});
test.afterEach(async () => f?.close());

test('a trackpad swipe left reveals the trash button; clicking it moves the agent to Trash (N)', async () => {
  await expect(trashBtn('claymore-b8')).toBeHidden();
  await expect(trashHead()).toHaveCount(0); // no Trash section while nothing is removed
  await wheelSwipe('claymore-b8', 80);
  await expect(trashBtn('claymore-b8')).toBeVisible();
  await expect.poll(() => row('claymore-b8').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41)).toBe(-56);
  await trashBtn('claymore-b8').click();
  await expect.poll(() => callsOf('trashSession')).toEqual([{ method: 'trashSession', args: [CLAYMORE] }]);
  await expect(row('claymore-b8')).toHaveCount(0);
  await expect(f.window.locator('.side .grp', { hasText: 'Waiting on you' })).toHaveText('Waiting on you (3)');
  await expect(trashHead()).toHaveText('Trash (1)');
  await expect(trashHead()).toHaveAttribute('aria-expanded', 'false'); // collapsed the first time
  await trashHead().click();
  const t = f.window.locator('.side .trashed', { hasText: 'claymore-b8' });
  await expect(t).toContainText('This Mac');
  await expect(t.getByRole('button', { name: 'Restore claymore-b8' })).toBeVisible();
});

test('a mouse drag left reveals the trash button too, and a plain click still opens the agent', async () => {
  await drag('song-7e', -70);
  await expect(trashBtn('song-7e')).toBeVisible();
  await expect(f.window.locator('.head .name')).not.toHaveText('song-7e'); // the drag didn't open it
  await trashBtn('song-7e').click();
  await expect.poll(() => callsOf('trashSession')).toEqual([{ method: 'trashSession', args: [SONG] }]);
  await expect(row('song-7e')).toHaveCount(0);
  await expect(trashHead()).toHaveText('Trash (1)');
  await row('ae-d2').click();
  await expect(f.window.locator('.head .name')).toHaveText('ae-d2');
});

test('Escape, a swipe right, a click elsewhere or revealing another row hides the trash button', async () => {
  await wheelSwipe('song-7e', 80);
  await expect(trashBtn('song-7e')).toBeVisible();
  await f.window.keyboard.press('Escape');
  await expect(trashBtn('song-7e')).toBeHidden();

  await wheelSwipe('song-7e', 80);
  await expect(trashBtn('song-7e')).toBeVisible();
  await f.window.waitForTimeout(400); // the next gesture
  await wheelSwipe('song-7e', -80);
  await expect(trashBtn('song-7e')).toBeHidden();

  await drag('song-7e', -70);
  await expect(trashBtn('song-7e')).toBeVisible();
  await f.window.locator('.head').click();
  await expect(trashBtn('song-7e')).toBeHidden();

  await drag('song-7e', -70);
  await drag('ae-d2', -70);
  await expect(trashBtn('ae-d2')).toBeVisible();
  await expect(trashBtn('song-7e')).toBeHidden(); // one at a time
  expect(await callsOf('trashSession')).toEqual([]);
});

test('⌘Z within 30 s restores the last removal, and the note goes', async () => {
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await expect(note()).toHaveText('Removed song-7e — ⌘Z to undo');
  await expect(row('song-7e')).toHaveCount(0);
  await f.window.keyboard.press('Meta+z');
  await expect.poll(() => callsOf('restoreSession')).toEqual([{ method: 'restoreSession', args: [SONG] }]);
  await expect(row('song-7e')).toHaveCount(1);
  await expect(note()).toHaveCount(0);
  await expect(trashHead()).toHaveCount(0);
});

test('after 30 s the note goes and ⌘Z does nothing', async () => {
  await f.window.clock.install();
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await expect(note()).toBeVisible();
  await f.window.clock.fastForward(29_000);
  await expect(note()).toBeVisible();
  await f.window.clock.fastForward(1_500);
  await expect(note()).toHaveCount(0);
  await f.window.keyboard.press('Meta+z');
  await f.window.waitForTimeout(300);
  expect(await callsOf('restoreSession')).toEqual([]);
  await expect(trashHead()).toHaveText('Trash (1)');
});

test('⌘Z in the composer is the text box\'s own undo, not a restore', async () => {
  await row('claymore-b8').click();
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await expect(note()).toBeVisible();
  const box = f.window.getByRole('textbox', { name: 'Message claymore-b8' });
  await box.focus();
  await f.window.keyboard.press('Meta+z');
  await f.window.waitForTimeout(300);
  expect(await callsOf('restoreSession')).toEqual([]);
  await expect(note()).toBeVisible();
  await box.blur();
  await f.window.keyboard.press('Meta+z');
  await expect.poll(() => callsOf('restoreSession')).toEqual([{ method: 'restoreSession', args: [SONG] }]);
});

test('a second removal replaces the undo target', async () => {
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await expect(trashHead()).toHaveText('Trash (1)'); // the first removal's redraw is done
  await drag('ae-d2', -70);
  await trashBtn('ae-d2').click();
  await expect(note()).toHaveText('Removed ae-d2 — ⌘Z to undo');
  await expect(trashHead()).toHaveText('Trash (2)');
  await f.window.keyboard.press('Meta+z');
  await expect(row('ae-d2')).toHaveCount(1);
  await expect(row('song-7e')).toHaveCount(0);
  await f.window.keyboard.press('Meta+z'); // nothing more to undo
  await f.window.waitForTimeout(300);
  expect((await callsOf('restoreSession')).length).toBe(1);
});

test('the header trash button asks first: Cancel keeps the agent, the Delete key removes it and shows the next agent', async () => {
  await row('cutlass').click();
  await expect(f.window.locator('.head .name')).toHaveText('cutlass');
  const names = await f.window.locator('.side .item.compact[data-go] .name').allTextContents();
  const next = names[names.indexOf('cutlass') + 1];
  const head = f.window.getByRole('button', { name: 'Remove this agent from Switchboard' });
  const dialog = f.window.getByRole('dialog');

  await head.click();
  await expect(dialog).toContainText('Remove cutlass from Switchboard?');
  await expect(dialog).toContainText('Its files in ~/.claude stay.');
  await expect(dialog.getByRole('button', { name: 'Remove' })).toBeFocused(); // the default
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await head.click();
  await f.window.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await callsOf('trashSession')).toEqual([]);

  await head.click();
  await f.window.keyboard.press('Delete');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => callsOf('trashSession')).toEqual([{ method: 'trashSession', args: ['5e550004-0000-4000-8000-000000000004'] }]);
  await expect(f.window.locator('.head .name')).toHaveText(next);
  await expect(trashHead()).toHaveText('Trash (1)');
});

test('in the confirm, Backspace and Enter remove too', async () => {
  const head = f.window.getByRole('button', { name: 'Remove this agent from Switchboard' });
  for (const [name, key] of [['song-7e', 'Backspace'], ['ae-d2', 'Enter']] as const) {
    await row(name).click();
    await expect(f.window.locator('.head .name')).toHaveText(name);
    await head.click();
    await expect(f.window.getByRole('dialog')).toContainText(`Remove ${name} from Switchboard?`);
    await f.window.keyboard.press(key);
    await expect(f.window.getByRole('dialog')).toHaveCount(0);
    await expect(row(name)).toHaveCount(0);
  }
  expect((await callsOf('trashSession')).length).toBe(2);
});

test('sections a user collapsed before this update stay collapsed; Trash still starts collapsed', async () => {
  await f.window.evaluate(() => localStorage.setItem('sidebar.collapsed', JSON.stringify(['saved', 'settings'])));
  await f.window.reload();
  const grp = (sec: string) => f.window.locator(`.side .grp[data-sec="${sec}"]`);
  await expect(grp('saved')).toHaveAttribute('aria-expanded', 'false');
  await expect(grp('settings')).toHaveAttribute('aria-expanded', 'false');
  await expect(grp('machine:local')).toHaveAttribute('aria-expanded', 'true');
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await expect(trashHead()).toHaveAttribute('aria-expanded', 'false');
  await trashHead().click(); // opened, it stays open
  await expect(trashHead()).toHaveAttribute('aria-expanded', 'true');
  expect(await f.window.evaluate(() => JSON.parse(localStorage.getItem('sidebar.collapsed')!))).toEqual(['saved', 'settings', 'trash']);
});

test('Restore in the Trash section brings the agent back at any time', async () => {
  await f.window.clock.install();
  await drag('song-7e', -70);
  await trashBtn('song-7e').click();
  await f.window.clock.fastForward(60_000); // long past the undo window
  await trashHead().click();
  await f.window.getByRole('button', { name: 'Restore song-7e' }).click();
  await expect.poll(() => callsOf('restoreSession')).toEqual([{ method: 'restoreSession', args: [SONG] }]);
  await expect(row('song-7e')).toHaveCount(1);
  await expect(trashHead()).toHaveCount(0);
});
