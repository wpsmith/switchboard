// The window's buttons go through executeCommand (plan Task 4), on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; its call log shows each executeCommand and what it called.
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchFake, type FakeApp } from './app';

const CLAYMORE = '5e550001-0000-4000-8000-000000000001';
const STRETCH = '5e550002-0000-4000-8000-000000000002';
type Call = { method: string; args: unknown[] };
let f: FakeApp;
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const sessionRow = (name: string) => f.window.locator('.side .item.compact[data-go]', { hasText: name });
const CLI = path.resolve(import.meta.dirname, '../../out/cli/switchboard.js');
/** Runs the built `switchboard` command against this app's socket (plan Task 7), so with the window closed too. */
const fromCli = (...argv: string[]) => promisify(execFile)(process.execPath, [CLI, ...argv], { env: { ...process.env, SWITCHBOARD_DATA_DIR: f.dataDir }, timeout: 20_000 });

test.afterEach(async () => {
  await f?.close();
});

test('New session in the sidebar runs agent.newSession, which opens the form', async () => {
  f = await launchFake();
  await f.window.locator('.side [data-new]').click();
  await expect(f.window.locator('#nsf')).toBeVisible();
  expect(await calls()).toContainEqual({ method: 'executeCommand', args: ['agent.newSession', {}] });
});

test('the header bell opens its notifications menu (mute, snooze, rules), and agent.toggleMute mutes', async () => {
  f = await launchFake();
  await sessionRow('claymore-b8').click();
  await f.window.locator('.head [data-bell]').click();
  await expect.poll(calls).toContainEqual({ method: 'showAgentMenu', args: [CLAYMORE, 'notify'] });
  await f.window.evaluate((id) => (window as unknown as { inbox: { executeCommand(c: string, a: object): Promise<unknown> } }).inbox.executeCommand('agent.toggleMute', { id }), CLAYMORE);
  await expect(f.window.locator('.head [data-bell]')).toHaveAttribute('data-muted', 'true');
  expect(await calls()).toContainEqual({ method: 'setMuted', args: [CLAYMORE, true] });
});

test('a quick answer runs asks.answerOption, which types the option', async () => {
  f = await launchFake();
  await f.window.locator('.side [data-ask="a1"]').click();
  await f.window.locator('#pin-a1 [data-answer="a1"][data-i="1"]').click();
  await expect.poll(calls).toContainEqual({ method: 'executeCommand', args: ['asks.answerOption', { askId: 'a1', index: 1 }] });
  expect(await calls()).toContainEqual({ method: 'send', args: [CLAYMORE, 'Use 2525', 'a1'] });
});

test('a window command from the terminal opens the window when it is closed', async () => {
  f = await launchFake();
  await f.window.close();
  await expect.poll(() => f.app.windows().length).toBe(0);
  const opened = f.app.waitForEvent('window');
  await fromCli('--command', 'agent.open', '--id', STRETCH);
  f.window = await opened;
  await expect(f.window.locator('.head .name')).toHaveText('stretch-3f');
  await f.window.close();
  await expect.poll(() => f.app.windows().length).toBe(0);
  const again = f.app.waitForEvent('window');
  await fromCli();
  f.window = await again;
  await expect(f.window.locator('.side')).toContainText('Waiting on you');
});
