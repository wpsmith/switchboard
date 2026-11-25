// ClaudeSettingsService's insights methods (plan Task 12): getInsights, insightExamples and removeRuleFromProjects,
// on a temp tree with real transcripts, a real insights.db and real writes. The refiner sees no Ollama, so grouping
// is by prefix. Paths come from a temp SWITCHBOARD_DATA_DIR; nothing reads the real ~/.claude.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPaths, type AppPaths } from '../../../src/main/app-paths';
import { InsightsDb } from '../../../src/main/claude-settings/insights-db';
import { InsightsRefiner } from '../../../src/main/claude-settings/model';
import { encodeFolder } from '../../../src/main/claude-settings/scan';
import { SchemaCache } from '../../../src/main/claude-settings/schema-cache';
import { ClaudeSettingsService } from '../../../src/main/claude-settings/service';
import { hashText } from '../../../src/main/claude-settings/write';
import type { ClaudeEvent } from '../../../src/shared/ipc';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { Session } from '../../../src/shared/types';

const BUNDLED = path.resolve(import.meta.dirname, '../../../resources/schemas');
const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

let tmp: string, paths: AppPaths, db: InsightsDb, svc: ClaudeSettingsService, events: ClaudeEvent[];
const work = (a: string) => path.join(tmp, 'work', a);
const local = (a: string) => path.join(work(a), '.claude/settings.local.json');
const shared = (a: string) => path.join(work(a), '.claude/settings.json');
const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
const session = (name: string): Session => ({
  id: name, name, cwd: work(name), machine: 'local', transcriptPath: '', pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1
});

let n = 0;
/** Appends one tool use and its result to api-7a's transcript. */
function use(command: string, result: 'ok' | 'rejected' = 'ok', agent = 'api-7a'): void {
  const id = `toolu_${++n}`, cwd = work(agent), sessionId = 's-1', timestamp = new Date().toISOString();
  const file = path.join(paths.projectsDir, encodeFolder(cwd), 's-1.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ type: 'assistant', uuid: `a${n}`, sessionId, cwd, timestamp, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }) + '\n'
    + JSON.stringify({ type: 'user', uuid: `r${n}`, sessionId, cwd, timestamp, permissionMode: 'default', message: { content: [{ type: 'tool_result', tool_use_id: id, content: result === 'ok' ? 'ok' : REJECTED }] } }) + '\n');
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ins-')));
  vi.stubEnv('SWITCHBOARD_DATA_DIR', path.join(tmp, 'data'));
  paths = appPaths();
  write(paths.claudeSettings, json({ permissions: { allow: [] } }));
  for (const a of ['api-7a', 'web-b8', 'docs-91']) fs.mkdirSync(work(a), { recursive: true });
  write(local('api-7a'), json({ permissions: { allow: ['Bash(git status)'] } }));
  events = [];
  fs.mkdirSync(paths.dataDir, { recursive: true });
  db = new InsightsDb(paths.insightsDb);
  const refiner = new InsightsRefiner({
    db, client: () => { throw new Error('no model in this test'); }, available: async () => [], settings: () => DEFAULT_SETTINGS, onRefined: () => {}
  });
  const schemas = new SchemaCache({ dir: paths.schemasDir, bundledDir: BUNDLED, url: paths.schemaUrl, catalogUrl: paths.schemaCatalogUrl });
  svc = new ClaudeSettingsService({
    paths, sessions: async () => ['api-7a', 'web-b8', 'docs-91'].map(session), schemas, emit: (e) => events.push(e), insights: { db, refiner }
  });
});
afterEach(() => {
  svc.stop();
  db.close();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('untrusted paths: getInsights and insightExamples refuse a path not in the list', async () => {
  await expect(svc.api.getInsights('/etc/hosts', '{}')).rejects.toThrow('Not a listed settings file');
  await expect(svc.api.getInsights(path.join(work('api-7a'), 'other.json'), '{}')).rejects.toThrow('Not a listed settings file');
  await expect(svc.api.insightExamples('/etc/hosts', 'Bash(cat:*)', 'ran')).rejects.toThrow('Not a listed settings file');
});

test('getInsights is null for .mcp.json, Claude Desktop, and text that does not parse', async () => {
  write(path.join(work('api-7a'), '.mcp.json'), json({ mcpServers: {} }));
  expect(await svc.api.getInsights(path.join(work('api-7a'), '.mcp.json'), '{}')).toBeNull();
  expect(await svc.api.getInsights(local('api-7a'), '{"permissions": {"allow": [],}}')).toBeNull();
});

test('a project file: prefix grouping of what ran, the deny from a rejection, history recorded; the scan is reused until the next open', async () => {
  for (let i = 0; i < 3; i++) use('npm test');
  use('npm publish', 'rejected');
  await svc.api.openSettingsFile(local('api-7a'));
  const text = fs.readFileSync(local('api-7a'), 'utf8');
  const r = (await svc.api.getInsights(local('api-7a'), text))!;
  expect(r.scope).toBe('project');
  expect(r.grouping).toEqual({ by: 'prefix' });
  expect(r.suggestions.find((s) => s.rule === 'Bash(npm test:*)')).toMatchObject({ section: 'allow', uses: 3, sessions: 1, risk: 'medium', wide: true });
  expect(r.suggestions.find((s) => s.section === 'deny')).toMatchObject({ rule: 'Bash(npm publish:*)', blocksApproved: 0 });
  expect(db.history(local('api-7a')).since).toBeGreaterThan(0);

  use('npm test');
  const again = (await svc.api.getInsights(local('api-7a'), text))!;
  expect(again.suggestions.find((s) => s.rule === 'Bash(npm test:*)')?.uses).toBe(3); // the open's scan

  await svc.api.openSettingsFile(local('api-7a'));
  const fresh = (await svc.api.getInsights(local('api-7a'), text))!;
  expect(fresh.suggestions.find((s) => s.rule === 'Bash(npm test:*)')?.uses).toBe(4);
});

test('the buffer is what counts: a rule the buffer already allows is not suggested', async () => {
  use('npm test');
  await svc.api.openSettingsFile(local('api-7a'));
  const r = (await svc.api.getInsights(local('api-7a'), json({ permissions: { allow: ['Bash(git status)', 'Bash(npm test:*)'] } })))!;
  expect(r.suggestions.filter((s) => s.section === 'allow')).toEqual([]);
  expect(r.coverage).toMatchObject({ current: 100 });
});

test('managed allowManagedPermissionRulesOnly: only the banner', async () => {
  write(paths.claudeManaged, json({ allowManagedPermissionRulesOnly: true, permissions: { allow: ['Bash(ls)'] } }));
  use('npm test');
  await svc.api.openSettingsFile(local('api-7a'));
  expect(await svc.api.getInsights(local('api-7a'), '{}')).toMatchObject({ banner: "Your organisation's rules are the only ones Claude uses here.", suggestions: [] });
});

test("the user file: a rule in 3 projects is promoted; covered comes from the saved file; no project file's env reaches the result", async () => {
  write(local('api-7a'), json({ env: { TOKEN: 's3cret' }, permissions: { allow: ['Bash(git status:*)'] } }));
  write(shared('web-b8'), json({ permissions: { allow: ['Bash(git status:*)'] } }));
  write(local('docs-91'), json({ permissions: { allow: ['Bash(git status *)'] } }));
  const saved = fs.readFileSync(paths.claudeSettings, 'utf8');
  const r = (await svc.api.getInsights(paths.claudeSettings, saved))!;
  expect(r.scope).toBe('user');
  const promote = r.suggestions.find((s) => s.section === 'promote')!;
  expect(promote).toMatchObject({ rule: 'Bash(git status:*)', action: 'add', list: 'allow' });
  expect([...promote.projects!].sort()).toEqual([work('api-7a'), work('docs-91'), work('web-b8')].sort());
  expect(JSON.stringify(r)).not.toContain('s3cret');

  // Added in the buffer only: no Covered yet, so nothing is removed from projects before the user file is saved.
  const buffer = json({ permissions: { allow: ['Bash(git status:*)'] } });
  const unsaved = (await svc.api.getInsights(paths.claudeSettings, buffer))!;
  expect(unsaved.suggestions.filter((s) => s.section === 'promote' || s.section === 'covered')).toEqual([]);

  write(paths.claudeSettings, buffer);
  const after = (await svc.api.getInsights(paths.claudeSettings, buffer))!;
  const covered = after.suggestions.find((s) => s.section === 'covered')!;
  expect(covered).toMatchObject({ action: 'remove-from-projects', rule: 'Bash(git status:*)' });
  expect(covered.targets!.map((t) => [t.path, t.line]).sort()).toEqual([[local('api-7a'), 7], [local('docs-91'), 4], [shared('web-b8'), 4]].sort());
});

test('insightExamples reads the transcripts afresh: distinct commands with that outcome, at most 10', async () => {
  use('npm test');
  use('npm test -- --watch=false');
  use('npm test');
  use('npm publish', 'rejected');
  await svc.api.openSettingsFile(local('api-7a'));
  await svc.api.getInsights(local('api-7a'), '{}');
  use('npm test --silent'); // after the open's scan
  expect(await svc.api.insightExamples(local('api-7a'), 'Bash(npm test:*)', 'ran')).toEqual(['npm test', 'npm test -- --watch=false', 'npm test --silent']);
  expect(await svc.api.insightExamples(local('api-7a'), 'Bash(npm publish:*)', 'rejected')).toEqual(['npm publish']);
  expect(await svc.api.insightExamples(local('api-7a'), 'Bash(npm publish:*)', 'ran')).toEqual([]);
  for (let i = 0; i < 12; i++) use(`npm test ${i}`);
  expect(await svc.api.insightExamples(local('api-7a'), 'Bash(npm test:*)', 'ran')).toHaveLength(10);
});

const baks = (kind: string) => {
  const dir = path.join(paths.backupsDir, kind);
  return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((id) => fs.readdirSync(path.join(dir, id)).filter((f) => f.endsWith('.bak'))) : [];
};
/** The saved user file's Covered suggestion for `rule`, as the panel would get it. */
async function coveredFor(rule: string) {
  const text = fs.readFileSync(paths.claudeSettings, 'utf8');
  return (await svc.api.getInsights(paths.claudeSettings, text))!.suggestions.find((s) => s.section === 'covered' && s.rule === rule)!;
}
const targetsOf = (c: { targets?: { path: string; hash: string; rule: string }[] }) => c.targets!.map(({ path, hash, rule }) => ({ path, hash, rule }));

test('removeRuleFromProjects writes only listed targets whose hash still matches, each with its own backup', async () => {
  write(paths.claudeSettings, json({ permissions: { allow: ['Bash(git status:*)'] } }));
  const a = json({ env: { KEEP: '1' }, permissions: { allow: ['Bash(git status:*)', 'Bash(ls)'] } });
  const b = json({ permissions: { allow: ['Bash(git status:*)'] } });
  write(local('api-7a'), a);
  write(shared('web-b8'), b);
  write(local('docs-91'), b);
  const outside = path.join(tmp, 'elsewhere/settings.json');
  write(outside, b);
  const targets = targetsOf(await coveredFor('Bash(git status:*)'));
  write(local('docs-91'), json({ permissions: { allow: ['Bash(git status:*)', 'Bash(pwd)'] } })); // changed since the hash was taken
  const docsNow = fs.readFileSync(local('docs-91'), 'utf8');

  const r = await svc.api.removeRuleFromProjects('Bash(git status:*)', 'allow', [...targets, { path: outside, hash: hashText(b), rule: 'Bash(git status:*)' }]);
  expect(Object.fromEntries(r.map((x) => [x.path, x.result.ok || x.result.reason]))).toEqual({
    [local('api-7a')]: true, [shared('web-b8')]: true, [local('docs-91')]: 'conflict', [outside]: 'not-listed'
  });
  expect(JSON.parse(fs.readFileSync(local('api-7a'), 'utf8'))).toEqual({ env: { KEEP: '1' }, permissions: { allow: ['Bash(ls)'] } });
  expect(JSON.parse(fs.readFileSync(shared('web-b8'), 'utf8'))).toEqual({ permissions: { allow: [] } });
  expect(fs.readFileSync(local('docs-91'), 'utf8')).toBe(docsNow);
  expect(fs.readFileSync(outside, 'utf8')).toBe(b);
  expect(baks('claude-local')).toHaveLength(1);
  expect(baks('claude-project')).toHaveLength(1);
});

test("removeRuleFromProjects removes each project line as it's spelled: `Bash(git status *)` under a user `Bash(git status:*)`", async () => {
  write(paths.claudeSettings, json({ permissions: { allow: ['Bash(git status:*)'] } }));
  write(local('api-7a'), json({ permissions: { allow: ['Bash(git status *)', 'Bash(ls)'] } }));
  const c = await coveredFor('Bash(git status:*)');
  expect(c.targets!.map((t) => t.rule)).toEqual(['Bash(git status *)']);
  const [r] = await svc.api.removeRuleFromProjects(c.rule, 'allow', targetsOf(c));
  expect(r.result.ok).toBe(true);
  expect(JSON.parse(fs.readFileSync(local('api-7a'), 'utf8')).permissions.allow).toEqual(['Bash(ls)']);
});

test('removeRuleFromProjects: two covered lines in one file are one edit, one write and one backup', async () => {
  write(paths.claudeSettings, json({ permissions: { allow: ['Bash(git:*)'] } }));
  write(local('api-7a'), json({ permissions: { allow: ['Bash(git status:*)', 'Bash(ls)', 'Bash(git log:*)'] } }));
  const c = await coveredFor('Bash(git:*)');
  expect(c.targets).toHaveLength(2);
  const r = await svc.api.removeRuleFromProjects(c.rule, 'allow', targetsOf(c));
  expect(r.map((x) => [x.path, x.result.ok])).toEqual([[local('api-7a'), true]]);
  expect(JSON.parse(fs.readFileSync(local('api-7a'), 'utf8')).permissions.allow).toEqual(['Bash(ls)']);
  expect(baks('claude-local')).toHaveLength(1);
});

test('removeRuleFromProjects writes nothing for a line the saved user rule does not cover, or one already gone', async () => {
  write(paths.claudeSettings, json({ permissions: { allow: ['Bash(git status:*)'] } }));
  const text = json({ permissions: { allow: ['Bash(git status:*)', 'Bash(rm -rf:*)'] } });
  write(local('api-7a'), text);
  const [r] = await svc.api.removeRuleFromProjects('Bash(git status:*)', 'allow', [{ path: local('api-7a'), hash: hashText(text), rule: 'Bash(rm -rf:*)' }]);
  expect(r.result).toEqual({ ok: false, reason: 'unchanged', message: 'settings.local.json has none of those lines now' });
  const [g] = await svc.api.removeRuleFromProjects('Bash(git status:*)', 'allow', [{ path: local('api-7a'), hash: hashText(text), rule: 'Bash(git diff:*)' }]);
  expect(g.result).toMatchObject({ ok: false, reason: 'unchanged' });
  expect(fs.readFileSync(local('api-7a'), 'utf8')).toBe(text);
  expect(baks('claude-local')).toEqual([]);
});

test('removeRuleFromProjects refuses the user file, a non-string rule, and a list other than allow, deny or ask', async () => {
  const before = fs.readFileSync(paths.claudeSettings, 'utf8');
  const [u] = await svc.api.removeRuleFromProjects('Bash(x)', 'allow', [{ path: paths.claudeSettings, hash: hashText(before), rule: 'Bash(x)' }]);
  expect(u.result).toMatchObject({ ok: false, reason: 'not-listed' });
  await expect(svc.api.removeRuleFromProjects(1 as unknown as string, 'allow', [])).rejects.toThrow();
  await expect(svc.api.removeRuleFromProjects('Bash(x)', 'env' as 'allow', [])).rejects.toThrow();
  await expect(svc.api.removeRuleFromProjects('Bash(x)', 'allow', [{ path: local('api-7a'), hash: 'x', rule: 2 as unknown as string }])).rejects.toThrow();
  expect(fs.readFileSync(paths.claudeSettings, 'utf8')).toBe(before);
});

test("the refiner's refined event names the open file, when it's that project's", async () => {
  svc.refined(work('api-7a'));
  expect(events).toEqual([]); // nothing open
  await svc.api.openSettingsFile(local('api-7a'));
  svc.refined(work('web-b8'));
  svc.refined(work('api-7a'));
  expect(events).toEqual([{ kind: 'refined', path: local('api-7a') }]);
});
