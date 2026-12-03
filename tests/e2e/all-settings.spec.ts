// The All settings screen and the settings.json notice (spec 5.4, plan Task 6) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; its call log shows each updateSettings and executeCommand.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp, openSettings } from './app';
import { BUILTIN_SETTINGS } from '../../src/main/config/schema';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const temps: string[] = [];
let f: FakeApp;

function fixtureWith(patch: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  temps.push(dir);
  const file = path.join(dir, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, ...patch }));
  return file;
}

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const row = (id: string) => f.window.locator(`.aset [data-id="${id}"]`);

test.afterEach(async () => {
  await f?.close();
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function openAll(): Promise<void> {
  await openSettings(f.window);
  await expect(f.window.locator('.aset')).toBeVisible();
}

test('All settings, from the gear, lists every setting grouped by category', async () => {
  f = await launchFake();
  await openAll();
  expect(await calls()).toContainEqual({ method: 'executeCommand', args: ['settings.open', {}] });
  await expect(f.window.locator('.aset [data-id]')).toHaveCount(BUILTIN_SETTINGS.length);
  const cats = [...new Set(BUILTIN_SETTINGS.map((s) => s.category))];
  await expect(f.window.locator('.aset h4')).toHaveText([...cats, 'Keyboard shortcuts']); // its commands: all-settings-json.spec.ts
  for (const s of BUILTIN_SETTINGS) await expect(row(s.id)).toContainText(s.description);
  await expect(row('home.sortOrder').locator('select')).toHaveValue('oldest');
});

test('typing "quiet" leaves only the quiet-hours and schedule settings', async () => {
  f = await launchFake();
  await openAll();
  await f.window.getByRole('searchbox', { name: 'Search settings' }).fill('quiet');
  await expect(f.window.locator('.aset [data-id]')).toHaveText([/notify\.quiet\.on/, /notify\.quiet\.from/, /notify\.quiet\.to/, /notify\.quiet\.days/, /notify\.quiet\.allow/, /notify\.schedules/]);
  await expect(f.window.locator('.aset h4')).toHaveText(['Notifications']);
});

test('an edit calls updateSettings; a changed setting says Modified, and Reset sets the default', async () => {
  f = await launchFake();
  await openAll();
  await expect(row('notify.soundsOn')).not.toContainText('Modified');
  await row('notify.soundsOn').getByRole('checkbox').uncheck();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { soundsOn: false } }] });
  await expect(row('notify.soundsOn')).toContainText('Modified');
  await row('notify.soundsOn').getByRole('button', { name: 'Reset' }).click();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { soundsOn: true } }] });
  await expect(row('notify.soundsOn')).not.toContainText('Modified');
  await expect(row('notify.soundsOn').getByRole('checkbox')).toBeChecked();

  await row('notify.reminderEveryMin').locator('select').selectOption('60');
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ notify: { reminderEveryMin: 60 } }] });
  await row('classifier.region').locator('input').fill('eu-west-1');
  await row('classifier.region').locator('input').press('Enter');
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ classifier: { region: 'eu-west-1' } }] });
  // Its default is unset, so Reset removes it (null) rather than writing a value.
  await row('classifier.region').getByRole('button', { name: 'Reset' }).click();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ classifier: { region: null } }] });
  await expect(row('classifier.region').locator('input')).toHaveValue('');
});

test('settings.json problems show at the top of the sidebar, and the button opens the file', async () => {
  const msg = 'settings.json has an error on line 3: Property name expected. Your last saved settings are still in use.';
  f = await launchFake(fixtureWith({
    configProblems: [
      { file: '/x/User/settings.json', line: 3, message: msg },
      { file: '/x/User/keybindings.json', message: 'keybindings.json: "cmd+q" has no command.' }
    ]
  }));
  const notice = f.window.locator('.side .cfgprob');
  await expect(notice).toHaveCount(2);
  await expect(notice.first().locator('.cfgmsg')).toHaveText(msg);
  await notice.first().getByRole('button', { name: 'Open settings.json' }).click();
  await expect.poll(calls).toContainEqual({ method: 'executeCommand', args: ['settings.openJson', {}] });
  await expect(f.window.locator('.ajson[data-file="settings"]')).toBeVisible(); // All settings' JSON view
  await f.window.getByRole('button', { name: 'Close settings' }).click();
  await notice.nth(1).getByRole('button', { name: 'Open keybindings.json' }).click();
  await expect.poll(calls).toContainEqual({ method: 'executeCommand', args: ['keybindings.openJson', {}] });
  await expect(f.window.locator('.ajson[data-file="keybindings"]')).toBeVisible();
});
