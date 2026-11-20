// The New session form (spec 6.10, prototype marker 20) on a FakeCore (see ./app.ts).
// MOCK: FakeCore stands in for the real Core; its fixture's `folders` stand in for the disk.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE, launchFake, type FakeApp } from './app';

const BASE = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const FOLDERS = {
  '~/Projects/personal': ['assistant', 'RR', 'song'],
  '~/Projects/personal/song': [],
  '~/Projects/personal/RR': ['api']
};
let f: FakeApp;
let tmp = '';

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const field = (label: string) => f.window.getByLabel(label, { exact: true });
const preview = () => f.window.locator('#nscmd');

test.beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  const file = path.join(tmp, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, folders: FOLDERS }));
  f = await launchFake(file);
  await f.window.getByRole('button', { name: 'New session' }).click();
  await expect(f.window.locator('.head .name')).toHaveText('New session');
});

test.afterEach(async () => {
  await f?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a typed name becomes a slug, and the preview uses the final slug', async () => {
  await field('Session name').fill('');
  await field('Session name').pressSequentially('My Fix Session!!');
  await expect(field('Session name')).toHaveValue('my-fix-session-');
  await expect(preview()).toContainText('-s my-fix-session -c');
});

test('picking a folder fills in the name, unless the name was typed by hand', async () => {
  await expect(field('Folder')).toHaveValue('~/Projects/personal/assistant');
  await expect(field('Session name')).toHaveValue('assistant');
  await f.window.getByRole('button', { name: 'Browse folders' }).click();
  const nav = f.window.locator('#fnav');
  await expect(nav.locator('.fn-item')).toHaveText(['assistant', 'RR', 'song']);
  await nav.getByRole('button', { name: 'song' }).click();
  await expect(nav.locator('.fn-empty')).toHaveText('No folders inside this one.');
  await nav.getByRole('button', { name: 'Use this folder' }).click();
  await expect(nav).toBeHidden();
  await expect(field('Folder')).toHaveValue('~/Projects/personal/song');
  await expect(field('Session name')).toHaveValue('song');

  await field('Session name').fill('mine');
  await f.window.getByRole('button', { name: 'Browse folders' }).click();
  await nav.getByRole('button', { name: 'personal' }).click();
  await nav.getByRole('button', { name: 'RR' }).click();
  await nav.getByRole('button', { name: 'Use this folder' }).click();
  await expect(field('Folder')).toHaveValue('~/Projects/personal/RR');
  await expect(field('Session name')).toHaveValue('mine');
});

test('the preview changes as you type', async () => {
  await expect(preview()).toHaveText("tmux new-session -d -s assistant -c ~/'Projects/personal/assistant' \\\n  claude --dangerously-skip-permissions --verbose --chrome");
  await field('Folder').fill('~/work/new thing');
  await expect(preview()).toContainText("-s new-thing -c ~/'work/new thing'");
  await field('First message (optional)').fill("fix it's bug");
  await expect(preview()).toContainText("--chrome 'fix it'\\''s bug'");
});

test('Start session calls launch and shows the receipt', async () => {
  await field('Session name').fill('My Fix Session!!');
  await field('First message (optional)').fill('hello');
  await f.window.getByRole('button', { name: 'Start session' }).click();
  await expect.poll(calls).toContainEqual({
    method: 'launch',
    args: [{ machine: 'local', dir: '~/Projects/personal/assistant', name: 'my-fix-session', prompt: 'hello', where: 'tmux' }]
  });
  await expect(f.window.locator('#nsf [role=status]')).toHaveText('Typed by FakeCore');
  await expect(field('First message (optional)')).toHaveValue('');
});

test('herdr preview shows two-step command', async () => {
  await f.window.getByLabel('herdr').check();
  await expect(preview()).toHaveText("pane=$(herdr pane split --direction right --cwd ~/'Projects/personal/assistant')   # new pane, prints its id\nherdr agent start assistant --kind claude --pane \"$pane\" -- --dangerously-skip-permissions --verbose --chrome");
  await field('Session name').fill('cb_worker v2');
  await field('First message (optional)').fill('go');
  await expect(preview()).toContainText('herdr agent start cb_worker-v2');
  await expect(preview()).toContainText("--chrome 'go'");
});
