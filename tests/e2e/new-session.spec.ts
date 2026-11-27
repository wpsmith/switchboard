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
// The names in a fake ~/.claude; FakeCore serves the settings variants under /fake/.claude (spec 6.10).
const CLAUDE_FILES = ['settings.json', 'settings.local.json', 'settings.og.json', 'settings.bedrock.json', 'settings.json.bak', 'CLAUDE.md'];
const CUTLASS = { id: 'cutlass', label: 'cutlass', state: 'connected', since: 1795014000000, enabled: true };
let f: FakeApp;
let tmp = '';

type Call = { method: string; args: unknown[] };
const calls = () => f.window.evaluate(() => (window as unknown as { inbox: { __calls(): Promise<Call[]> } }).inbox.__calls());
const field = (label: string) => f.window.locator('.main').getByLabel(label, { exact: true }); // not the title bar's Settings gear
const preview = () => f.window.locator('#nscmd');

test.beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-e2e-fixture-'));
  const file = path.join(tmp, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify({ ...BASE, folders: FOLDERS, claudeFiles: CLAUDE_FILES, machines: [...BASE.machines, CUTLASS] }));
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
  await f.window.getByRole('radio', { name: 'herdr' }).check();
  await expect(preview()).toHaveText("pane=$(herdr pane split --direction right --cwd ~/'Projects/personal/assistant')   # new pane, prints its id\nherdr agent start assistant --kind claude --pane \"$pane\" -- --dangerously-skip-permissions --verbose --chrome");
  await field('Session name').fill('cb_worker v2');
  await field('First message (optional)').fill('go');
  await expect(preview()).toContainText('herdr agent start cb_worker-v2');
  await expect(preview()).toContainText("--chrome 'go'");
});

test('Settings lists the ~/.claude variants; picking one adds --settings to the preview and the launch, and is remembered', async () => {
  const sel = field('Settings');
  await expect(sel.locator('option')).toHaveText(['Default (settings.json)', 'settings.bedrock.json', 'settings.og.json']);
  await expect(sel).toHaveValue('');
  await expect(preview()).not.toContainText('--settings');

  await sel.selectOption({ label: 'settings.bedrock.json' });
  await expect(preview()).toContainText("--chrome --settings '/fake/.claude/settings.bedrock.json'");
  await expect.poll(calls).toContainEqual({ method: 'updateSettings', args: [{ launch: { settingsFile: '/fake/.claude/settings.bedrock.json' } }] });

  await f.window.getByRole('radio', { name: 'herdr' }).check();
  await expect(preview()).toContainText("--chrome --settings '/fake/.claude/settings.bedrock.json'");
  await f.window.getByRole('button', { name: 'Start session' }).click();
  await expect.poll(calls).toContainEqual({
    method: 'launch',
    args: [{ machine: 'local', dir: '~/Projects/personal/assistant', name: 'assistant', prompt: '', where: 'herdr', settingsFile: '/fake/.claude/settings.bedrock.json' }]
  });

  // After a reload (the form's own state is gone), the remembered file is still picked.
  await f.window.reload();
  await f.window.getByRole('button', { name: 'New session' }).click();
  await expect(field('Settings')).toHaveValue('/fake/.claude/settings.bedrock.json');
});

test('a remembered file that is gone falls back to settings.json, with a note', async () => {
  await f.window.evaluate(() => (window as unknown as { inbox: { updateSettings(p: unknown): Promise<void> } }).inbox.updateSettings({ launch: { settingsFile: '/fake/.claude/settings.litellm.json' } }));
  await f.window.reload();
  await f.window.getByRole('button', { name: 'New session' }).click();
  await expect(field('Settings')).toHaveValue('');
  await expect(f.window.locator('#nssnote')).toHaveText('settings.litellm.json is no longer in ~/.claude, so this uses settings.json.');
  await expect(preview()).not.toContainText('--settings');
});

test('a remote machine hides Settings and never gets --settings', async () => {
  await field('Settings').selectOption({ label: 'settings.og.json' });
  await expect(preview()).toContainText('--settings');
  await field('Machine').selectOption('cutlass');
  await expect(field('Settings')).toBeHidden();
  await expect(preview()).not.toContainText('--settings');
  await f.window.getByRole('button', { name: 'Start session' }).click();
  await expect.poll(calls).toContainEqual({
    method: 'launch',
    args: [{ machine: 'cutlass', dir: '~/Projects/personal/assistant', name: 'assistant', prompt: '', where: 'tmux' }]
  });
  await field('Machine').selectOption('local');
  await expect(field('Settings')).toBeVisible();
  await expect(preview()).toContainText("--settings '/fake/.claude/settings.og.json'");
});
