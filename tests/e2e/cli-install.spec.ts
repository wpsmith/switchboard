// The terminal command's note, Install row and short name field (spec 5.5, plan Task 8) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; its `cliConflicts` map stands in for the login shell's conflict check.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, patchSnapshot, type FakeApp } from './app';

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

test.afterEach(async () => {
  await f?.close();
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

test('the first-run note says the command was installed, and Undo uninstalls it', async () => {
  f = await launchFake(fixtureWith({ cliNote: { text: 'Installed the `switchboard` command.', undo: true } }));
  const note = f.window.locator('.side .clinote');
  await expect(note).toHaveText('Installed the switchboard command. Undo×'); // the backticks show as code
  await note.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(calls).toContainEqual({ method: 'executeCommand', args: ['app.uninstallCommand', {}] });
  await expect(note).toHaveCount(0);
});

test('× dismisses the note without uninstalling, and a new note shows again', async () => {
  f = await launchFake(fixtureWith({ cliNote: { text: 'Installed the `switchboard` command.', undo: true } }));
  const note = f.window.locator('.side .clinote');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  expect((await calls()).some((c) => c.method === 'executeCommand')).toBe(false); // never undoes the install

  await patchSnapshot(f.app, { cliNote: { text: '`sb` is already a shell function', undo: false } });
  await expect(note.locator('span')).toHaveText('sb is already a shell function');
});

test('All settings has the Install row, and a taken short name says what it is', async () => {
  f = await launchFake(fixtureWith({ cliConflicts: { sbf: 'a shell function' } }));
  await f.window.locator('.side [data-allset]').click();
  const section = f.window.locator('.aset section', { has: f.window.locator('h4', { hasText: 'Terminal command' }) });
  await section.getByRole('button', { name: 'Install' }).click();
  await expect.poll(calls).toContainEqual({ method: 'executeCommand', args: ['app.installCommand', {}] });
  await expect(section.getByRole('button', { name: 'Uninstall' })).toBeVisible();

  const field = section.locator('[data-id="cli.shortName"] input');
  await field.fill('sbf');
  await field.press('Enter');
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ cli: { shortName: 'sbf' } }] });
  await expect(section.locator('.clinote')).toHaveText('sbf is already a shell function');
  await expect(section.locator('.clinote code')).toHaveText('sbf');
});
