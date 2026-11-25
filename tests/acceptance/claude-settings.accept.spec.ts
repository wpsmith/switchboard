// Claude settings editor acceptance: spec 5.2 (opening it), 5.5 (saving and backups), 5.6 and 5.8 (project insights).
// Written first and committed red (plan Task A1); the plan's wave 5 turns it green. Each test quotes the spec lines it proves.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
// Every Claude path is under the harness's temp folder (SWITCHBOARD_* overrides); nothing reads or writes the real ~/.claude.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

async function openSession(name: string) {
  const row = acc.window.getByText(name, { exact: true }).first();
  await expect(row, `session ${name} is listed`).toBeVisible({ timeout: 10_000 });
  await row.click();
}

const ORIGINAL = '{\n  "permissions": {\n    "allow": ["Bash(git status)"]\n  }\n}\n';

test.describe('claude settings editor', () => {
  // Spec 5.2: the agent header's gear opens the project's settings file.
  // Spec 5.5: "Back up, if the file exists, into Switchboard's data folder (below). The backup is mode 0600, whatever the
  //           original's mode." and "Save makes a 0600 .bak under the data folder's backups/, and none next to the file".
  // Spec 5.6: "Nothing is written until the normal Save."
  // Spec 5.8: "Approved uses not covered by an existing rule are grouped into rules, such as Bash(npm test:*)" and
  //           "Suggested deny rules come from rejected uses ... A deny suggestion says how many approved uses it would also have blocked."
  test('from the gear, an insight\'s Add to allow, then Save, writes the rule and a 0600 backup in the data folder', async () => {
    const s = await acc.addSession('api-7a');
    const cwd = path.join(acc.root, 'work', 'api-7a');
    const dotClaude = path.join(cwd, '.claude');
    const file = path.join(dotClaude, 'settings.local.json');
    fs.mkdirSync(dotClaude, { recursive: true });
    fs.writeFileSync(file, ORIGINAL, { mode: 0o600 });
    for (let i = 0; i < 3; i++) await s.toolUse('Bash', { command: 'npm test' }, 'ok');
    await s.toolUse('Bash', { command: 'npm publish' }, 'rejected');

    await openSession('api-7a');
    const gear = acc.window.getByRole('button', { name: 'Claude settings for this project' });
    await expect(gear, 'the agent header has the Claude settings gear').toBeVisible({ timeout: 10_000 });
    await gear.click();

    await expect(acc.window.locator('.tb .tpath'), 'the local settings file is open').toHaveText(/\.claude\/settings\.local\.json$/, { timeout: 10_000 });
    const card = acc.window.locator('.ic', { hasText: 'Bash(npm test:*)' });
    await expect(card, 'an allow suggestion for npm test').toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('3 uses in 1 session');
    await expect(card.locator('.risk')).toHaveText('medium');

    await card.getByRole('button', { name: 'Add to allow' }).click();
    await expect(card, 'the suggestion is applied to the buffer').toContainText('Added to allow');
    expect(fs.readFileSync(file, 'utf8'), 'nothing is written before Save').toBe(ORIGINAL);

    await acc.window.locator('.monaco-editor .view-lines').click();   // ⌘S saves while the editor has focus (jsonEditorFocus)
    await acc.window.keyboard.press('Meta+S');
    await expect.poll(() => JSON.parse(fs.readFileSync(file, 'utf8')).permissions?.allow, { message: 'Save wrote the rule', timeout: 10_000 })
      .toEqual(['Bash(git status)', 'Bash(npm test:*)']);

    const kindDir = path.join(acc.root, 'data', 'backups', 'claude-local');
    const ids = fs.readdirSync(kindDir);
    expect(ids, 'one backup folder, named by a 16-hex stable id').toHaveLength(1);
    expect(ids[0]).toMatch(/^[0-9a-f]{16}$/);
    const idDir = path.join(kindDir, ids[0]);
    expect(fs.readFileSync(path.join(idDir, 'path.txt'), 'utf8').trim(), 'path.txt names the original').toBe(fs.realpathSync(file));
    const baks = fs.readdirSync(idDir).filter((n) => n.endsWith('.bak'));
    expect(baks, 'one backup of settings.local.json').toHaveLength(1);
    expect(baks[0]).toMatch(/^settings\.local\.json\..*\.bak$/);
    const bak = path.join(idDir, baks[0]);
    expect(fs.statSync(bak).mode & 0o777, 'the backup is mode 0600').toBe(0o600);
    expect(fs.readFileSync(bak, 'utf8'), 'the backup holds the original').toBe(ORIGINAL);
    expect(fs.readdirSync(dotClaude), 'no backup or temp file next to the original').toEqual(['settings.local.json']);

    const deny = acc.window.locator('.ic', { hasText: 'Bash(npm publish:*)' });
    await expect(deny, 'a deny suggestion from the rejected use').toBeVisible();
    await expect(deny).toContainText('would have blocked 0 approved uses');
  });
});
