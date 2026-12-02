// Set up and sign in to AWS (aws spec 5 and 6) on a FakeCore (see ./app.ts): a signed-out machine's Sign in to AWS
// shows the code, then the machines it reconnected; a missing CLI or profile says what to do; Bedrock's expired sign-in
// in Model settings; Setup's AWS rows.
// MOCK: FakeCore stands in for the real Core: awsPlan serves the fixture's awsPlans, and a sign-in shows its code for
// awsSignInMs, then connects every signed-out machine. No AWS CLI runs.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ask, AwsPlan, Machine, SetupRow } from '../../src/shared/types';
import { FIXTURE, fakeCalls, launchFake, openSettings, type FakeApp } from './app';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const machine = (id: string, state: Machine['state'], awsProfile: string): Machine => ({ id, label: id, state, since: Date.now() - 3 * 60_000, enabled: true, awsProfile });
const SIGNED_OUT: Ask = {
  id: 'machine:stretch-dev', sessionId: null, machine: 'stretch-dev', kind: 'machine', itemId: null,
  question: 'AWS sign-in expired. Sign in so the app can read and reply to sessions there again.', context: '', options: [],
  blocked: true, since: Date.now() - 3 * 60_000, state: 'open', answerItemId: null, closedAt: null
};
const PLAN: AwsPlan = { profile: 'stretch', cli: true, exists: true, session: 'acme', covers: ['stretch-gpu'] };

let f: FakeApp | undefined;
const temps: string[] = [];

function fixture(extra: Record<string, unknown> = {}): string {
  const snap = {
    ...BASE,
    machines: [BASE.machines[0], machine('stretch-dev', 'signed-out', 'stretch'), machine('stretch-gpu', 'signed-out', 'stretch-gpu')],
    asks: [...BASE.asks, SIGNED_OUT],
    awsPlans: { 'stretch-dev': PLAN },
    awsCode: 'KQWP-RTZD',
    awsSignInMs: 1500,
    ...extra
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-aws-'));
  temps.push(dir);
  fs.writeFileSync(path.join(dir, 'snap.json'), JSON.stringify(snap));
  return path.join(dir, 'snap.json');
}

test.afterEach(async () => {
  await f?.close();
  f = undefined;
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const dialog = (w: Page) => w.locator('#main .signin-ui');
const calls = async (method: string) => (await fakeCalls(f!.window)).filter((c) => c.method === method);
const openDialog = async () => {
  await f!.window.locator('.side .mrow', { hasText: 'stretch-dev' }).getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(dialog(f!.window)).toBeVisible();
};

test('signed out → Sign in to AWS → the code while it runs → every machine on the session reconnected', async () => {
  f = await launchFake(fixture());
  await openDialog();
  const d = dialog(f.window);
  await expect(d.locator('pre.cmd')).toHaveText('aws sso login --profile stretch');
  await expect(d.locator('.covers')).toHaveText('Profile stretch, SSO session acme. This sign-in also covers stretch-gpu.');
  expect(await calls('signIn'), 'opening the dialog runs nothing').toEqual([]);
  await d.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  const running = d.locator('.you-box');
  await expect(running).toContainText('Finish signing in in your browser.');
  await expect(running.locator('.code')).toHaveText('KQWP-RTZD');
  await expect(running.getByRole('button', { name: 'Open the page again' })).toBeVisible();
  await running.getByRole('button', { name: 'Open the page again' }).click();
  expect(await calls('signInPage')).toEqual([{ method: 'signInPage', args: ['open'] }]);
  await expect(d.getByRole('button', { name: 'Sign in to AWS', exact: true }), 'no second sign-in while one runs').toHaveCount(0);
  await expect(d.locator('.ok-box')).toHaveText('Signed in to AWS as profile stretch. stretch-dev and stretch-gpu reconnected.');
  expect(await calls('signIn')).toEqual([{ method: 'signIn', args: ['stretch-dev', 'run'] }]);
  await expect(f.window.locator('.side .mrow', { hasText: 'stretch-dev' }), 'the machine ask closes').toHaveCount(0);
});

test('Cancel stops it: the failure says so, with Try again', async () => {
  f = await launchFake(fixture({ awsSignInMs: 60_000 }));
  await openDialog();
  const d = dialog(f.window);
  await d.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await d.locator('.you-box').getByRole('button', { name: 'Cancel' }).click();
  await expect(d.getByRole('alert')).toHaveText('Cancelled.');
  await expect(d.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test("no AWS CLI: Install the AWS CLI opens Setup; a profile that doesn't exist: Set up AWS sign-in opens aws configure sso", async () => {
  f = await launchFake(fixture({ awsPlans: { 'stretch-dev': { ...PLAN, cli: false, exists: false, session: null, covers: [] } } }));
  await openDialog();
  await expect(dialog(f.window)).toContainText("The AWS CLI isn't installed.");
  await dialog(f.window).getByRole('button', { name: 'Install the AWS CLI' }).click();
  await expect(f.window.locator('.setupv')).toBeVisible();
  await f.close();

  f = await launchFake(fixture({ awsPlans: { 'stretch-dev': { ...PLAN, exists: false, session: null, covers: [] } } }));
  await openDialog();
  const d = dialog(f.window);
  await expect(d).toContainText("Profile stretch doesn't exist on this Mac yet.");
  await d.getByRole('button', { name: 'Set up AWS sign-in' }).click();
  await expect.poll(() => calls('signIn')).toEqual([{ method: 'signIn', args: ['stretch-dev', 'setup'] }]);
  await expect(d.getByRole('button', { name: 'Check again' })).toBeVisible();
});

test("Bedrock's expired AWS sign-in in Model settings: Sign in to AWS, then it's gone and ask detection uses the model", async () => {
  const settings = { ...BASE.settings, classifier: { ...BASE.settings.classifier, provider: 'bedrock', profile: 'bedrock' } };
  f = await launchFake(fixture({
    settings, classifierStatus: 'rules-only', bedrockAuth: { using: 'profile', profile: 'bedrock', fromClaude: false, expired: true },
    awsPlans: { bedrock: { profile: 'bedrock', cli: true, exists: true, session: 'acme', covers: ['stretch-dev', 'stretch-gpu'] } }
  }));
  await openSettings(f.window, 'Model settings');
  const box = f.window.locator('.asks-ui .expired');
  await expect(box).toContainText('AWS sign-in for profile bedrock expired. Ask detection is rules only until you sign in.');
  await expect(box.locator('.covers')).toHaveText('Profile bedrock, SSO session acme. This sign-in also covers stretch-dev and stretch-gpu.');
  await box.getByRole('button', { name: 'Sign in to AWS' }).click();
  await expect(f.window.locator('.asks-ui .you-box .code')).toHaveText('KQWP-RTZD');
  await expect(f.window.locator('.asks-ui .ok-box')).toHaveText('Signed in to AWS as profile bedrock. stretch-dev and stretch-gpu reconnected. Ask detection is using the model again.');
  await expect(box).toHaveCount(0);
  expect(await calls('bedrockSignIn')).toEqual([{ method: 'bedrockSignIn', args: ['run'] }]);
});

test("Setup's AWS group: the AWS CLI's Install, and Set up for a missing profile", async () => {
  const rows: SetupRow[] = [
    { id: 'claude', state: 'done', version: '2.1.334' },
    { id: 'aws', state: 'missing', action: 'install', note: "Downloads AWS CLI 2.43.2, 66 MB, from awscli.amazonaws.com. Checks AWS's signature and Apple's notarization. Installs it for you only in `~/.local/share/aws-cli`, with `aws` in ~/.local/bin." },
    { id: 'awsAuth', state: 'missing', action: 'terminal', note: "stretch-gpu uses the profile `stretch`, which doesn't exist yet. Set up opens Terminal running `aws configure sso --profile stretch`." }
  ];
  f = await launchFake(fixture({ setup: [{ checkedAt: null, rows }] }));
  await openSettings(f.window, 'Setup');
  const group = f.window.locator('.setupv .sg', { has: f.window.getByRole('heading', { name: /^AWS/ }) });
  await expect(group.locator('h4')).toHaveText('AWS · for remote machines and Bedrock, optional');
  await expect(group.locator('li[data-id="aws"]')).toContainText('AWS CLI');
  await expect(group.locator('li[data-id="aws"]')).toContainText('Installs it for you only in ~/.local/share/aws-cli');
  await expect(group.getByRole('button', { name: 'Install, AWS CLI' })).toBeVisible();
  await group.getByRole('button', { name: 'Set up, AWS sign-in' }).click();
  await expect.poll(() => calls('setupAct')).toEqual([{ method: 'setupAct', args: ['awsAuth'] }]);
});

test("Open on Bedrock's expired sign-in panel goes to Model settings", async () => {
  const settings = { ...BASE.settings, classifier: { ...BASE.settings.classifier, provider: 'bedrock', profile: 'bedrock' } };
  f = await launchFake(fixture({ settings, classifierStatus: 'rules-only', bedrockAuth: { using: 'profile', profile: 'bedrock', fromClaude: false, expired: true } }));
  await f.app.evaluate(({ ipcMain }, n) => void ipcMain.emit('inbox:__notify', {}, n),
    { event: 'machine', sessionId: null, askId: null, title: 'Ask detection', body: 'AWS sign-in for profile bedrock expired. Asks are found by rules only until you sign in.', options: [] });
  await expect.poll(() => f!.app.windows().filter((w) => w !== f!.window).length).toBe(1);
  await f.app.windows().find((w) => w !== f!.window)!.getByRole('button', { name: 'Open' }).click();
  await expect(f.window.locator('.asks-ui .expired')).toContainText('AWS sign-in for profile bedrock expired.');
});
