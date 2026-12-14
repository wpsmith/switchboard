// Remote machines in the UI (spec 6.4 machine ask, 6.8, 6.10; prototype markers 3, 7, 8, 20) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; its `checks` say what checkMachine finds, and signIn runs no AWS CLI.
import { test, expect, type Locator } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, menuHookFile, type FakeApp, openSettings } from './app';
import { launchCommandString } from '../../src/main/launch/command';
import type { Ask, Machine, MachineState, Session } from '../../src/shared/types';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const T = BASE.machines[0].since as number;
const machine = (id: string, state: MachineState, enabled = true, awsProfile?: string): Machine =>
  ({ id, label: id, state, since: Date.now() - 35 * 60_000, enabled, awsProfile, ...(awsProfile && { cloud: 'aws' as const }) });
const session = (n: number, m: string, name: string): Session => ({
  ...BASE.sessions[0], id: `r${n}`, machine: m, name, cwd: `/home/dev/${name}`, transcriptPath: `/home/dev/.claude/projects/x/r${n}.jsonl`,
  target: { kind: 'tmux', machine: m, pane: `%${n}`, label: `${name}:0` }, lastActivity: T
});
const SIGNED_OUT: Ask = {
  id: 'machine:stretch-dev', sessionId: null, machine: 'stretch-dev', kind: 'machine', itemId: null,
  question: 'AWS sign-in expired. Sign in so the app can read and reply to sessions there again.', context: '', options: [],
  blocked: true, since: Date.now() - 35 * 60_000, state: 'open', answerItemId: null, closedAt: null
};
const REMOTE_ASK: Ask = { ...BASE.asks[0], id: 'ra', sessionId: 'r1', machine: 'cutlass', itemId: null, question: 'Deploy the API to staging now?' };

let f: FakeApp, dir: string;

async function launch(checks: Record<string, MachineState> = {}, args: string[] = [], more: Machine[] = []) {
  const snap = {
    ...BASE,
    machines: [BASE.machines[0], machine('cutlass', 'connected', true, 'dev-profile'), machine('claymore', 'connected', true, 'dev-profile'), machine('stretch-dev', 'signed-out', true, 'dev-profile'),
      machine('stretch-ws', 'unreachable', true, 'dev-profile'), machine('ftp.example.com', 'unreachable', false), ...more],
    sessions: [...BASE.sessions, session(1, 'cutlass', 'cutlass-api'), session(2, 'claymore', 'claymore-web'),
      session(3, 'stretch-dev', 'permits-dev'), session(4, 'stretch-ws', 'permits-ws')],
    asks: [...BASE.asks, REMOTE_ASK, SIGNED_OUT],
    checks
  };
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-machines-'));
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snap));
  f = await launchFake(path.join(dir, 'snapshot.json'), args);
}

test.afterEach(async () => {
  await f?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const group = (name: string): Locator => f.window.locator('.side .grp').filter({ has: f.window.getByText(name, { exact: true }) });
const machineAsk = () => f.window.locator('.side .mrow', { hasText: 'stretch-dev' });
const dialog = () => f.window.locator('#main');

test('the sidebar groups sessions by machine, with each remote machine\'s state', async () => {
  await launch();
  await expect(f.window.locator('.side .grp > span:first-child')).toContainText(['This Mac', 'cutlass', 'claymore', 'stretch-dev', 'stretch-ws']);
  await expect(group('This Mac').locator('.mst')).toHaveCount(0);
  await expect(group('cutlass').locator('.mst')).toHaveText('connected');
  await expect(group('stretch-dev').locator('.mst')).toHaveText('signed out');
  await expect(group('stretch-ws').locator('.mst')).toHaveText('unreachable');
  await expect(group('ftp.example.com'), 'a host turned off has no group').toHaveCount(0);
  // Prototype marker 8: the problem notices under the heading.
  await expect(f.window.locator('.side .mprob', { hasText: 'AWS sign-in for profile dev-profile expired' })).toBeVisible();
  await expect(f.window.locator('.side .mprob', { hasText: 'The instance may be stopped' }).getByRole('button', { name: 'Try again' })).toBeVisible();
});

test("a machine whose sessions can't be listed shows the error under its heading, even with no sessions", async () => {
  await launch({}, [], [{ ...machine('dev-box', 'connected'), problem: 'bash: line 1: claude: command not found' }]);
  await expect(group('dev-box').locator('.mst')).toHaveText('connected');
  await expect(f.window.locator('.side .mprob', { hasText: 'dev-box' })).toHaveCount(0);
  await expect(f.window.locator('.side .mprob').filter({ hasText: "Can't list its sessions" })).toHaveText("Can't list its sessions: bash: line 1: claude: command not found");
});

test('a signed-out machine waits on you with Sign in to AWS, and a remote ask carries its machine label', async () => {
  await launch();
  await expect(f.window.getByText('Waiting on you (6)')).toBeVisible();
  await expect(machineAsk()).toContainText('AWS sign-in expired. Sign in so the app can read and reply to sessions there again.');
  await expect(machineAsk().getByRole('button', { name: 'Sign in to AWS' })).toBeVisible();
  await expect(machineAsk().getByRole('button', { name: "I've signed in" })).toBeVisible();
  // It keeps the sidebar item's grid, so its clock sits on the top line, above the text, not over it
  expect(await machineAsk().evaluate((e) => getComputedStyle(e).display)).toBe('grid');
  const end = (await machineAsk().locator('.end').boundingBox())!, snip = (await machineAsk().locator('.snip').first().boundingBox())!;
  expect(end.y + end.height).toBeLessThanOrEqual(snip.y);
  const remote = f.window.locator('.side .item', { hasText: 'cutlass-api', has: f.window.locator('.snip') });
  await expect(remote.locator('.mlabel')).toHaveText('cutlass');
});

test('clicking the ask opens the sign-in confirmation; nothing runs until Sign in to AWS', async () => {
  await launch();
  await machineAsk().locator('.snip').first().click();
  await expect(dialog().getByText('aws sso login --profile dev-profile')).toBeVisible();
  expect((await calls()).some((c) => c.method === 'signIn'), 'opening the confirmation runs nothing').toBe(false);
  await dialog().getByRole('button', { name: 'Copy the command' }).click();
  await expect.poll(calls).toContainEqual({ method: 'signIn', args: ['stretch-dev', 'copy'] });
  await dialog().getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect.poll(calls).toContainEqual({ method: 'signIn', args: ['stretch-dev', 'run'] });
});

test('the Sign in to AWS buttons open the confirmation too', async () => {
  await launch();
  await machineAsk().getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(dialog().getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
  await f.window.getByRole('button', { name: 'New session' }).click();
  await f.window.locator('.side .mprob').getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(dialog().getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
});

test('picking the signed-out machine in the menu bar opens Sign in to AWS for it', async () => {
  const hook = menuHookFile();
  await launch({}, ['-r', hook]);
  await expect(machineAsk()).toBeVisible();
  await expect.poll(() => f.app.evaluate(() => !!(globalThis as { __trayMenu?: unknown }).__trayMenu)).toBe(true);
  await f.app.evaluate(() => {
    type Item = { label: string; click(): void };
    (globalThis as unknown as { __trayMenu: { items: Item[] } }).__trayMenu.items.find((i) => i.label.startsWith('stretch-dev:'))!.click();
  });
  await expect(dialog().getByText('AWS sign-in for stretch-dev has expired')).toBeVisible();
  await expect(dialog().getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
  expect((await calls()).some((c) => c.method === 'signIn'), 'opening the dialog runs nothing').toBe(false);
  fs.rmSync(path.dirname(hook), { recursive: true, force: true });
});

test("I've signed in checks the machine: connected, the ask closes", async () => {
  await launch({ 'stretch-dev': 'connected' });
  await machineAsk().getByRole('button', { name: "I've signed in" }).click();
  await expect.poll(calls).toContainEqual({ method: 'checkMachine', args: ['stretch-dev'] });
  await expect(machineAsk()).toHaveCount(0);
  await expect(group('stretch-dev').locator('.mst')).toHaveText('connected');
  await expect(f.window.getByText('Waiting on you (5)')).toBeVisible();
});

test("I've signed in while still signed out says so in the ask", async () => {
  await launch({ 'stretch-dev': 'signed-out' });
  await machineAsk().getByRole('button', { name: "I've signed in" }).click();
  await expect(machineAsk()).toContainText('Still signed out');
});

test('Try again on an unreachable machine checks it', async () => {
  await launch({ 'stretch-ws': 'unreachable' });
  await f.window.locator('.side .mprob').getByRole('button', { name: 'Try again' }).click();
  await expect.poll(calls).toContainEqual({ method: 'checkMachine', args: ['stretch-ws'] });
  await expect(f.window.locator('.side .mprob', { hasText: 'The instance may be stopped' })).toContainText('Still unreachable');
});

test('the New session Machine picker greys out machines that are not connected, and a remote preview is the ssh command', async () => {
  await launch();
  await f.window.getByRole('button', { name: 'New session' }).click();
  const picker = f.window.getByLabel('Machine', { exact: true });
  await expect(picker.locator('option')).toHaveText(['This Mac', 'cutlass', 'claymore', 'stretch-dev (signed out)', 'stretch-ws (unreachable)']);
  await expect(picker.locator('option:disabled')).toHaveText(['stretch-dev (signed out)', 'stretch-ws (unreachable)']);
  await picker.selectOption({ label: 'cutlass' });
  await f.window.getByLabel('Folder', { exact: true }).fill('~/cutlass/api');
  await f.window.getByLabel('Session name', { exact: true }).fill('api-fix');
  await expect(f.window.locator('#nscmd')).toHaveText(launchCommandString({ machine: 'cutlass', dir: '~/cutlass/api', name: 'api-fix', prompt: '', where: 'tmux' }));
});

test('Settings list every host with an on/off switch', async () => {
  await launch();
  await openSettings(f.window, 'Notifications');
  const ftp = f.window.getByRole('checkbox', { name: 'ftp.example.com' });
  await expect(f.window.getByRole('checkbox', { name: 'cutlass' })).toBeChecked();
  await expect(ftp).not.toBeChecked();
  await ftp.check();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ hosts: { 'ftp.example.com': true } }] });
  await expect(ftp).toBeChecked();
  await f.window.getByRole('checkbox', { name: 'cutlass' }).uncheck();
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ hosts: { cutlass: false } }] });
});

test('a machine whose SSH goes through AWS has a cloud by its name, naming its profile and region; a plain one has none', async () => {
  await launch({}, [], [{ ...machine('dev-box', 'connected'), problem: 'claude: command not found' }, { ...machine('ec2-box', 'connected', false), cloud: 'aws', awsProfile: 'stretch', awsRegion: 'us-east-1' }]);
  const cloud = group('cutlass').getByRole('img', { name: 'AWS · profile dev-profile' });
  await expect(cloud).toBeVisible();
  await expect(cloud).toHaveAttribute('title', 'AWS · profile dev-profile');
  await expect(group('dev-box').locator('.cloud')).toHaveCount(0);
  await expect(group('This Mac').locator('.cloud')).toHaveCount(0);
  // The thread header names the machine its replies go to.
  await f.window.locator('.side .item', { hasText: 'cutlass-api' }).last().click();
  await expect(f.window.locator('.head .via')).toHaveText('Replies go to tmux pane cutlass-api:0, over SSH to cutlass');
  await expect(f.window.locator('.head .via .cloud')).toHaveAttribute('title', 'AWS · profile dev-profile');
  // Settings > Notifications > Machines: hosts that are off keep theirs.
  await openSettings(f.window, 'Notifications');
  const row = (host: string) => f.window.locator('label.line', { has: f.window.locator(`[data-host="${host}"]`) });
  await expect(row('ec2-box').getByRole('img', { name: 'AWS · profile stretch · us-east-1' })).toHaveAttribute('title', 'AWS · profile stretch · us-east-1');
  await expect(row('ftp.example.com').locator('.cloud')).toHaveCount(0);
});

test('a remote session\'s header names its machine, with its cloud; a local session\'s names none', async () => {
  await launch();
  await f.window.locator('.side .item', { hasText: 'cutlass-api' }).last().click();
  const nrow = f.window.locator('.main .head .nrow');
  await expect(nrow.locator('.name')).toHaveText('cutlass-api');
  await expect(nrow.locator('.mlabel')).toHaveText('Runs on cutlass');
  await expect(nrow.locator('.mlabel')).toHaveCSS('position', 'static');
  await expect(nrow.getByRole('img', { name: 'AWS · profile dev-profile' })).toHaveAttribute('title', 'AWS · profile dev-profile');
  if (process.env.SB_SHOTS) await f.window.locator('.main .head').screenshot({ path: path.join(process.env.SB_SHOTS, 'thread-header-remote.png') });
  await f.window.locator('.side .item', { hasText: BASE.sessions[0].name }).first().click();
  await expect(nrow.locator('.name')).toHaveText(BASE.sessions[0].name);
  await expect(nrow.locator('.mlabel, .cloud')).toHaveCount(0);
});

test('Open on a machine-problem panel opens Sign in to AWS for that machine (spec 6.8)', async () => {
  await launch();
  await expect(machineAsk()).toBeVisible();
  await f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n),
    { event: 'machine', sessionId: null, askId: null, title: 'stretch-dev', body: 'AWS sign-in for profile dev-profile expired.', options: [] });
  await expect.poll(() => f.app.windows().filter((w) => w !== f.window).length).toBe(1);
  const panel = f.app.windows().find((w) => w !== f.window)!;
  await panel.getByRole('button', { name: 'Open' }).click();
  await expect(dialog().getByText('AWS sign-in for stretch-dev has expired')).toBeVisible();
  await expect(dialog().getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
  expect((await calls()).some((c) => c.method === 'signIn'), 'opening the dialog runs nothing').toBe(false);
});

test('an icon in the sidebar says whether each agent is local or remote', async () => {
  await launch();
  const row = (name: string) => f.window.locator('.side .item.compact[data-go]', { hasText: name });
  await expect(row('cutlass-api').locator('.where')).toHaveAttribute('aria-label', 'Remote agent on cutlass');
  await expect(row('claymore-b8').locator('.where')).toHaveAttribute('aria-label', 'Local agent on this Mac');
  await expect(f.window.locator('.side [data-ask="ra"] .where')).toHaveAttribute('aria-label', 'Remote agent on cutlass');
  await expect(f.window.locator('.side .where svg')).not.toHaveCount(0);
});
