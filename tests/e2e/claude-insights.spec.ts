// The insights panel (plan Task 12, spec 5.6–5.9, Review Focus 5): suggestions applied to the buffer with Undo,
// examples read live, the user panel's promote and Remove from N projects, and model text escaped. In the built app
// on a FakeCore and real files under a temp folder (./claude-fixture.ts), with no Ollama (127.0.0.1:9).
// MOCK: FakeCore stands in for the real Core; tests/stubs stand in for afplay, claude and herdr.
import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { launchFake, type FakeApp } from './app';
import { claudeFixture, type ClaudeFixture } from './claude-fixture';
import { InsightsDb } from '../../src/main/claude-settings/insights-db';

let f: FakeApp | undefined;
let fx: ClaudeFixture;
test.afterEach(async () => {
  await f?.close();
  f = undefined;
  fs.rmSync(fx.root, { recursive: true, force: true });
});

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
const local = (a: string) => path.join(fx.paths.work(a), '.claude/settings.local.json');
const shared = (a: string) => path.join(fx.paths.work(a), '.claude/settings.json');
const transcript = () => {
  const dir = path.join(fx.root, 'projects', fx.paths.work('api-7a').replace(/[^a-zA-Z0-9]/g, '-'));
  return path.join(dir, fs.readdirSync(dir)[0]);
};

/** Appends a Bash use and its result to api-7a's transcript. */
function use(command: string, result: 'ok' | 'rejected' = 'ok'): void {
  const id = `toolu_e2e_${Math.random().toString(36).slice(2)}`, cwd = fx.paths.work('api-7a'), at = new Date().toISOString();
  const common = { sessionId: 's0000001-0000-4000-8000-000000000001', cwd, timestamp: at, userType: 'external', version: '2.1.329' };
  fs.appendFileSync(transcript(), JSON.stringify({ ...common, type: 'assistant', uuid: `a-${id}`, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }) + '\n'
    + JSON.stringify({ ...common, type: 'user', uuid: `r-${id}`, permissionMode: 'default', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result === 'ok' ? 'ok' : "The user doesn't want to proceed with this tool use. The tool use was rejected." }] } }) + '\n');
}

/** `before` may return more env, such as a data folder it filled. */
async function launch(o: { managed?: boolean } = {}, before?: (fx: ClaudeFixture) => Record<string, string> | void): Promise<Page> {
  fx = claudeFixture({ managed: o.managed });
  fs.writeFileSync(fx.paths.user, json({ permissions: { allow: [] } })); // the fixture's user Bash(npm test:*) would cover npm test
  const env = before?.(fx) ?? {};
  f = await launchFake(fx.fixture, [], { ...fx.env, ...env });
  await expect(f.window.locator('.main .head .name')).not.toBeEmpty();
  return f.window;
}

const run = (w: Page, id: string, args: Record<string, unknown> = {}) =>
  w.evaluate(([id, args]) => (window as unknown as { inbox: { executeCommand(id: string, a: unknown): Promise<{ ok: boolean }> } }).inbox.executeCommand(id, args), [id, args] as const);
const modal = (w: Page) => w.getByRole('dialog', { name: 'Settings', exact: true });
const cs = (w: Page) => modal(w).locator('.cs');
const right = (w: Page) => cs(w).locator('.right');
const sec = (w: Page, name: string) => right(w).getByRole('region', { name });
const card = (w: Page, name: string, rule: string) => sec(w, name).locator('.ic', { has: w.locator('.rule', { hasText: new RegExp(`^${rule.replace(/[()*]/g, '\\$&')}$`) }) });
const tpath = (w: Page) => cs(w).locator('.tb .tpath');
const editor = (w: Page) => cs(w).locator('.cs-ed .monaco-editor');
const lines = (w: Page) => cs(w).locator('.cs-ed .view-lines');
const saveBtn = (w: Page) => cs(w).locator('.tb [data-act="save"]');
const backups = (kind: string): string[] => {
  const dir = path.join(f!.dataDir, 'backups', kind);
  return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((id) => fs.readdirSync(path.join(dir, id)).filter((n) => n.endsWith('.bak'))) : [];
};

async function openFile(w: Page, p: string): Promise<void> {
  expect(await run(w, 'claude.openSettingsFiles')).toEqual({ ok: true });
  await cs(w).locator(`.fbtn[data-path="${p}"]`).click();
  await expect(tpath(w)).toHaveAttribute('title', p);
}

async function setText(w: Page, text: string): Promise<void> {
  await editor(w).click();
  await w.keyboard.press('Meta+A');
  await w.keyboard.insertText(text);
  await w.keyboard.press('Meta+Shift+ArrowDown');
  await w.keyboard.press('Backspace');
}

test('the project panel: grouped without a model, coverage, counts, risk and the wide note; deny and Show uses', async () => {
  const w = await launch({}, () => use('npm publish --dry-run'));
  await openFile(w, local('api-7a'));
  await expect(right(w).locator('.ihk')).toHaveText('Permission insights');
  await expect(right(w).locator('.model.off')).toContainText('Grouped without a local model.');
  await expect(right(w).locator('.cov')).toHaveText(/^These \d+ rules cover \d+% of what ran here\.$/);
  await expect(right(w).locator('.cov2')).toHaveText(/^Your current rules cover \d+%\. Suggestions are ranked by prompts saved\.$/);

  const npm = card(w, 'Suggested allow rules', 'Bash(npm test:*)');
  await expect(npm.locator('.im')).toHaveText('1 use in 1 session · 1 prompt saved');
  await expect(npm.locator('.risk')).toHaveText('medium');
  await expect(npm.locator('.iwide')).toHaveText('Also allows commands that never ran here.');
  // Review Focus 5: every wildcard says so, and nothing is called safe.
  for (const c of await sec(w, 'Suggested allow rules').locator('.ic').all()) {
    if (/\*/.test(await c.locator('.rule').first().innerText())) await expect(c.locator('.iwide')).toHaveText(/^Also allows (commands|files) that never ran here\.$/);
    await expect(c.locator('.risk')).toHaveText(/^(low|medium|high)$/);
  }

  // npm publish --dry-run ran, so the deny is the exact command.
  const deny = card(w, 'Suggested deny rules', 'Bash(npm publish)');
  await expect(deny.locator('.im')).toHaveText('You rejected it 1 time in 1 session · would have blocked 0 approved uses');
  await expect(deny.locator('.iwide')).toContainText('Bash(npm publish:*) would also have blocked 1 approved use');

  use('npm test --silent'); // after the open's scan: Show uses reads the transcripts afresh
  await npm.getByRole('button', { name: 'Show uses' }).click();
  await expect(npm.locator('.ex li')).toHaveText(['npm test', 'npm test --silent', "Read just now from this folder's transcripts."]);
  await npm.getByRole('button', { name: 'Hide uses' }).click();
  await expect(npm.locator('.ex')).toHaveCount(0);
  await deny.getByRole('button', { name: 'Show rejected uses' }).click();
  await expect(deny.locator('.ex li').first()).toHaveText('npm publish');
});

test('Add to allow edits only the buffer; ⌘Z and Undo take it out; Save writes it and the suggestion goes', async () => {
  const w = await launch();
  await openFile(w, local('api-7a'));
  const before = fs.readFileSync(local('api-7a'), 'utf8');
  const allow = sec(w, 'Suggested allow rules');
  const add = async () => {
    await card(w, 'Suggested allow rules', 'Bash(npm test:*)').getByRole('button', { name: 'Add to allow' }).click();
    const done = allow.locator('.ic.done');
    await expect(done).toContainText('Added to allow');
    await expect(done).toContainText('Unsaved: in the editor only, until you save.');
    await expect(lines(w)).toContainText('Bash(npm test:*)');
    return done;
  };
  await add();
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(before);

  await lines(w).click();
  await w.keyboard.press('Meta+Z');
  await expect(lines(w)).not.toContainText('Bash(npm test:*)');
  await expect(allow.locator('.ic.done')).toHaveCount(0);
  await expect(card(w, 'Suggested allow rules', 'Bash(npm test:*)')).toBeVisible();

  await (await add()).getByRole('button', { name: 'Undo' }).click();
  await expect(lines(w)).not.toContainText('Bash(npm test:*)');
  await expect(card(w, 'Suggested allow rules', 'Bash(npm test:*)')).toBeVisible();

  await add();
  await saveBtn(w).click();
  await expect.poll(() => JSON.parse(fs.readFileSync(local('api-7a'), 'utf8')).permissions.allow).toEqual(['Bash(git status)', 'Bash(npm test:*)']);
  await expect(allow.locator('.ic.done')).toHaveCount(0);
  await expect(card(w, 'Suggested allow rules', 'Bash(npm test:*)')).toHaveCount(0);
});

test('a syntax error turns the actions off, with the reason', async () => {
  const w = await launch();
  await openFile(w, local('api-7a'));
  const add = card(w, 'Suggested allow rules', 'Bash(npm test:*)').getByRole('button', { name: 'Add to allow' });
  await expect(add).toBeEnabled();
  await setText(w, '{"permissions": {"allow": ["Bash(git status)",]}}');
  await expect(right(w).locator('.idis')).toHaveText('Fix the JSON errors to apply suggestions.');
  await expect(add).toBeDisabled();
});

test('the user panel: promote from 3 projects; after Save it is Covered; Remove from 3 projects writes each file once, each line as spelled', async () => {
  const rule = 'Bash(git status:*)';
  const w = await launch({}, () => {
    fs.writeFileSync(local('api-7a'), json({ permissions: { allow: [rule, 'Bash(git status --short)'] } })); // two covered lines, one file
    fs.writeFileSync(shared('web-b8'), json({ permissions: { allow: [rule], deny: ['Read(./.env)'] } }));
    fs.mkdirSync(path.dirname(local('docs-91')), { recursive: true });
    fs.writeFileSync(local('docs-91'), json({ env: { TOKEN: 's3cret' }, permissions: { allow: ['Bash(ls)', 'Bash(git status *)'] } })); // the other spelling
  });
  await openFile(w, fx.paths.user);
  await expect(right(w).locator('.ihk')).toHaveText('Permission insights · user');
  const promote = card(w, 'Promote to your user settings', rule);
  await expect(promote.locator('.im')).toHaveText(/^Allowed in 3 projects: /);
  for (const a of ['api-7a', 'web-b8', 'docs-91']) await expect(promote.locator('.im')).toContainText(a);
  await expect(right(w)).not.toContainText('s3cret');

  await promote.getByRole('button', { name: 'Add to allow' }).click();
  await expect(sec(w, 'Promote to your user settings').locator('.ic.done')).toContainText('After you save, it shows under Covered');
  await expect(sec(w, 'Covered by your user rules').locator('.ic')).toHaveCount(0); // not before the user file is saved
  await saveBtn(w).click();
  const covered = card(w, 'Covered by your user rules', rule);
  await expect(covered.getByRole('button', { name: 'Remove from 3 projects' })).toBeVisible();
  const userText = fs.readFileSync(fx.paths.user, 'utf8');

  await covered.getByRole('button', { name: 'Remove from 3 projects' }).click();
  const d = w.getByRole('dialog', { name: `Remove ${rule} from 3 projects?` });
  await expect(d).toContainText('Your user settings already allow it. These lines would go:');
  await expect(d.locator('.dl li')).toHaveCount(4);
  await expect(d.locator('.dl li', { hasText: 'docs-91' })).toContainText('line 8: "Bash(git status *)",');
  await expect(d.locator('.dl li', { hasText: 'api-7a' })).toHaveText([/line 4: "Bash\(git status:\*\)",/, /line 5: "Bash\(git status --short\)",/]);
  await expect(d).toContainText("Each file is backed up into Switchboard's data folder first, then written. The file open in the editor isn't touched.");
  await d.getByRole('button', { name: 'Remove from 3 files' }).click();
  await expect(w.locator('dialog.dlg h3')).toHaveText(`Removed ${rule} from 3 files`);
  await expect(w.locator('dialog.dlg .dl li')).toHaveCount(3); // one row per file
  expect(JSON.parse(fs.readFileSync(local('api-7a'), 'utf8')).permissions.allow).toEqual([]);
  expect(JSON.parse(fs.readFileSync(shared('web-b8'), 'utf8')).permissions).toEqual({ allow: [], deny: ['Read(./.env)'] });
  expect(JSON.parse(fs.readFileSync(local('docs-91'), 'utf8'))).toEqual({ env: { TOKEN: 's3cret' }, permissions: { allow: ['Bash(ls)'] } });
  expect(backups('claude-local')).toHaveLength(2);
  expect(backups('claude-project')).toHaveLength(1);
  await w.locator('dialog.dlg').getByRole('button', { name: 'Close' }).click();
  expect(fs.readFileSync(fx.paths.user, 'utf8')).toBe(userText); // the open file isn't touched
  await expect(cs(w).locator('.tb .tgrp')).not.toContainText('Unsaved changes');
  await expect(sec(w, 'Covered by your user rules').locator('.ic')).toHaveCount(0);
});

test('no insights panel for .mcp.json or Claude Desktop', async () => {
  const mcp = () => path.join(fx.paths.work('api-7a'), '.mcp.json');
  const w = await launch({}, () => fs.writeFileSync(mcp(), json({ mcpServers: {} })));
  for (const p of [mcp(), path.join(fx.paths.desktopDir, 'cfg-default.json'), fx.paths.desktopMcp]) {
    await openFile(w, p);
    await expect(cs(w)).not.toHaveClass(/\bwide\b/);
    await expect(right(w)).toBeEmpty();
  }
});

test("managed allowManagedPermissionRulesOnly: only the organisation's banner", async () => {
  const w = await launch({ managed: true }, (fx) => fs.writeFileSync(fx.paths.managed, json({ allowManagedPermissionRulesOnly: true, permissions: { allow: ['Bash(ls)'] } })));
  await openFile(w, local('api-7a'));
  await expect(right(w).locator('.ihs')).toHaveText("Your organisation's rules are the only ones Claude uses here.");
  await expect(right(w).locator('.ic')).toHaveCount(0);
});

test('"Set up a local model for smarter grouping" opens Model settings', async () => {
  const w = await launch();
  await openFile(w, local('api-7a'));
  await right(w).getByRole('button', { name: 'Set up a local model for smarter grouping' }).click();
  await expect(modal(w).locator('.spane .head .name')).toHaveText('Model settings');
});

test("a cached refinement's model text is shown as text, never as HTML", async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const w = await launch({}, (fx) => {
    const dataDir = path.join(fx.root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const snap = JSON.parse(fs.readFileSync(fx.fixture, 'utf8'));
    snap.settings.claude = { insights: { model: 'qwen3' } };
    fs.writeFileSync(fx.fixture, JSON.stringify(snap));
    const st = fs.statSync(transcript());
    const key = createHash('sha256').update(JSON.stringify(['qwen3', [[transcript(), st.size, st.mtimeMs]]])).digest('hex');
    const db = new InsightsDb(path.join(dataDir, 'insights.db'));
    db.setCached(fx.paths.work('api-7a'), key, { model: 'qwen3', rules: [{ rule: 'Bash(npm test:*)', list: 'allow', risk: 'medium', what: evil }], summary: `${evil} summary` });
    db.close();
    return { SWITCHBOARD_DATA_DIR: dataDir };
  });
  await openFile(w, local('api-7a'));
  await expect(right(w).locator('.model')).toContainText('Using local model qwen3, on this Mac.');
  const npm = card(w, 'Suggested allow rules', 'Bash(npm test:*)');
  await expect(npm.locator('.iw')).toHaveText(evil);
  await expect(right(w).locator('.msum')).toContainText(`${evil} summary`);
  await expect(right(w).locator('img')).toHaveCount(0);
});
