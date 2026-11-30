// ClaudeSettingsService (plan Task 7) on a temp tree: paths from a temp SWITCHBOARD_DATA_DIR, so every Claude path
// lands under <data>/test-home/ and nothing is fetched. Real files and a real fs.watch; nothing is mocked.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { appPaths, type AppPaths } from '../../../src/main/app-paths';
import { SchemaCache } from '../../../src/main/claude-settings/schema-cache';
import { ClaudeSettingsService } from '../../../src/main/claude-settings/service';
import { hashText } from '../../../src/main/claude-settings/write';
import type { ClaudeEvent } from '../../../src/shared/ipc';
import type { Session } from '../../../src/shared/types';

// The service's own save can return later than the watcher's debounce (a slow read-back or prune); `slow` holds the
// return back by that much, around the real write.
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock('../../../src/main/claude-settings/write', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../../src/main/claude-settings/write')>();
  return {
    ...m,
    writeSettingsFile: async (...a: Parameters<typeof m.writeSettingsFile>) => {
      const r = await m.writeSettingsFile(...a);
      await new Promise((res) => setTimeout(res, slow.ms));
      return r;
    }
  };
});

const BUNDLED = path.resolve(import.meta.dirname, '../../../resources/schemas');

let tmp: string, paths: AppPaths, project: string, events: ClaudeEvent[], svc: ClaudeSettingsService;

const session = (cwd: string): Session => ({
  id: '1', name: 'api-7a', cwd, machine: 'local', transcriptPath: '', pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1
});
const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits until `n` events arrived, or `ms` passed. */
async function eventsAfter(ms: number, n = 1): Promise<ClaudeEvent[]> {
  for (const end = Date.now() + ms; Date.now() < end && events.length < n; ) await sleep(20);
  return events;
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-svc-')));
  vi.stubEnv('SWITCHBOARD_DATA_DIR', path.join(tmp, 'data'));
  paths = appPaths();
  project = path.join(tmp, 'api-7a');
  write(paths.claudeSettings, '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n');
  write(path.join(project, '.mcp.json'), '{ "mcpServers": {} }\n');
  events = [];
  const schemas = new SchemaCache({ dir: paths.schemasDir, bundledDir: BUNDLED, url: paths.schemaUrl, catalogUrl: paths.schemaCatalogUrl });
  svc = new ClaudeSettingsService({ paths, sessions: async () => [session(project)], schemas, emit: (e) => events.push(e) });
});
afterEach(() => {
  slow.ms = 0;
  vi.restoreAllMocks();
  svc.stop();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('every path is under the temp data folder', () => {
  expect(paths.claudeSettings.startsWith(tmp)).toBe(true);
  expect(paths.schemaUrl).toBe('');
});

test('opening the user file gives its text, hash, the schema and the rule pattern; .mcp.json gets no schema', async () => {
  const f = await svc.api.openSettingsFile(paths.claudeSettings);
  const text = fs.readFileSync(paths.claudeSettings, 'utf8');
  expect(f.text).toBe(text);
  expect(f.hash).toBe(hashText(text));
  expect(f.ref.kind).toBe('claude-user');
  expect((f.schema as { properties: Record<string, unknown> }).properties.attribution).toBeDefined();
  expect(f.schemaDate).toBeGreaterThan(0);
  expect(typeof f.rulePattern).toBe('string');
  expect(new RegExp(f.rulePattern!, 'u').test('Bash(npm test)')).toBe(true);

  const m = await svc.api.openSettingsFile(path.join(project, '.mcp.json'));
  expect(m.ref.kind).toBe('project-mcp');
  expect(m.schema).toBeNull();
  expect(m.rulePattern).toBeNull(); // tool-name completion only in Claude Code's own settings files
  expect(m.text).toBe('{ "mcpServers": {} }\n');
});

test('a listed file that is missing opens with text and hash null', async () => {
  const f = await svc.api.openSettingsFile(path.join(project, '.claude/settings.local.json'));
  expect(f).toMatchObject({ text: null, hash: null });
});

test('untrusted paths: a save outside the list writes nothing, and the reads reject', async () => {
  const outside = path.join(tmp, 'hosts');
  write(outside, 'x');
  await expect(svc.api.saveSettingsFile(outside, '{}', hashText('x'), false)).resolves.toMatchObject({ ok: false, reason: 'not-listed' });
  expect(fs.readFileSync(outside, 'utf8')).toBe('x');
  await expect(svc.api.saveSettingsFile('/etc/hosts', '{}', null, false)).resolves.toMatchObject({ ok: false, reason: 'not-listed' });
  await expect(svc.api.openSettingsFile(outside)).rejects.toThrow();
  await expect(svc.api.listBackups(outside)).rejects.toThrow();
  await expect(svc.api.readBackup(outside, outside)).rejects.toThrow();
  await expect(svc.api.readBackup(paths.claudeSettings, '../../x')).rejects.toThrow();
  await expect(svc.api.readBackup(paths.claudeSettings, outside)).rejects.toThrow();
  // Only the listed string itself: not a `..` spelling, another case (APFS ignores it), or a symlink to a listed file.
  const link = path.join(tmp, 'link.json');
  fs.symlinkSync(paths.claudeSettings, link);
  for (const p of [`${project}/x/../.mcp.json`, paths.claudeSettings.replace('/.claude/', '/.CLAUDE/'), link]) {
    await expect(svc.api.saveSettingsFile(p, '{}', null, false)).resolves.toMatchObject({ ok: false, reason: 'not-listed' });
    await expect(svc.api.openSettingsFile(p)).rejects.toThrow();
    await expect(svc.api.listBackups(p)).rejects.toThrow();
  }
  expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).toBe('{ "mcpServers": {} }\n');
});

test('a save backs the file up, and listBackups and readBackup find it', async () => {
  const before = fs.readFileSync(paths.claudeSettings, 'utf8');
  const r = await svc.api.saveSettingsFile(paths.claudeSettings, '{}\n', hashText(before), false);
  expect(r).toMatchObject({ ok: true, hash: hashText('{}\n') });
  expect(fs.readFileSync(paths.claudeSettings, 'utf8')).toBe('{}\n');
  const backups = await svc.api.listBackups(paths.claudeSettings);
  expect(backups).toHaveLength(1);
  expect(backups[0].file.startsWith(paths.backupsDir)).toBe(true);
  expect(path.dirname(backups[0].file)).toBe((await svc.api.openSettingsFile(paths.claudeSettings)).backupsFolder);
  expect(await svc.api.readBackup(paths.claudeSettings, backups[0].file)).toBe(before);
});

test('refreshSchema with no URL fails and keeps the bundled date', async () => {
  const f = await svc.api.openSettingsFile(paths.claudeSettings);
  expect(await svc.api.refreshSchema()).toEqual({ ok: false, schemaDate: f.schemaDate });
});

// Review Focus 1: the file changes on disk while it's open.
test('once the watcher is live, an external write emits one changed event within 1 s, with the new hash', async () => {
  await svc.api.openSettingsFile(paths.claudeSettings);
  // A write right after opening races the watcher going live (the armed check covers that, a second later); wait past it.
  await sleep(1_200);
  expect(events).toEqual([]);
  fs.writeFileSync(paths.claudeSettings, '{ "model": "x" }\n');
  expect(await eventsAfter(1_000)).toEqual([{ kind: 'changed', path: paths.claudeSettings, hash: hashText('{ "model": "x" }\n') }]);
  await sleep(400);
  expect(events).toHaveLength(1);
}, 15_000);

test("the service's own save emits none", async () => {
  const f = await svc.api.openSettingsFile(paths.claudeSettings);
  expect(await svc.api.saveSettingsFile(paths.claudeSettings, '{}\n', f.hash, false)).toMatchObject({ ok: true });
  await sleep(600);
  expect(events).toEqual([]);
});

test("the service's own save emits none, even when it returns after the debounce", async () => {
  slow.ms = 500;
  const f = await svc.api.openSettingsFile(paths.claudeSettings);
  expect(await svc.api.saveSettingsFile(paths.claudeSettings, '{}\n', f.hash, false)).toMatchObject({ ok: true });
  await sleep(400);
  expect(events).toEqual([]);
});

test('a save whose text is not a string is refused and writes nothing', async () => {
  const f = await svc.api.openSettingsFile(paths.claudeSettings);
  const before = fs.readFileSync(paths.claudeSettings, 'utf8');
  for (const bad of [['{}'], new Uint8Array([123, 125]), { a: 1 }, null]) {
    await expect(svc.api.saveSettingsFile(paths.claudeSettings, bad as unknown as string, f.hash, false)).resolves.toMatchObject({ ok: false });
  }
  expect(fs.readFileSync(paths.claudeSettings, 'utf8')).toBe(before);
});

test('an older backup beside the user file that is a symlink is neither listed nor read', async () => {
  const secret = path.join(tmp, 'secret');
  write(secret, 'private');
  const link = `${paths.claudeSettings}.switchboard-backup-1`;
  fs.symlinkSync(secret, link);
  expect(await svc.api.listBackups(paths.claudeSettings)).toEqual([]);
  await expect(svc.api.readBackup(paths.claudeSettings, link)).rejects.toThrow();
});

test('an atomic replace (temp file, then rename over it) emits one', async () => {
  await svc.api.openSettingsFile(paths.claudeSettings);
  const t = path.join(path.dirname(paths.claudeSettings), '.settings.json.tmp-1');
  fs.writeFileSync(t, '{ "env": {} }\n');
  fs.renameSync(t, paths.claudeSettings);
  // A busy Mac can take seconds to deliver; then wait past the debounce and the armed check for a second event.
  expect(await eventsAfter(5_000)).toEqual([{ kind: 'changed', path: paths.claudeSettings, hash: hashText('{ "env": {} }\n') }]);
  await sleep(1_500);
  expect(events).toHaveLength(1);
}, 15_000);

test('a change the folder watcher never reports (made before it went live) still emits once', async () => {
  // fs.watch that arms but never calls back: what a FSEvents stream that started after the change looks like.
  const realWatch = fs.watch;
  vi.spyOn(fs, 'watch').mockImplementation(((dir: fs.PathLike) => realWatch(dir, () => {})) as typeof fs.watch);
  await svc.api.openSettingsFile(paths.claudeSettings);
  fs.writeFileSync(paths.claudeSettings, '{ "a": 1 }\n');
  expect(await eventsAfter(5_000)).toEqual([{ kind: 'changed', path: paths.claudeSettings, hash: hashText('{ "a": 1 }\n') }]);
  await sleep(1_500);
  expect(events).toHaveLength(1);
}, 15_000);

test('a change after the armed check that the folder watcher never reports (it went live late, on a busy Mac) still emits once', async () => {
  const realWatch = fs.watch;
  vi.spyOn(fs, 'watch').mockImplementation(((dir: fs.PathLike) => realWatch(dir, () => {})) as typeof fs.watch);
  await svc.api.openSettingsFile(paths.claudeSettings);
  await sleep(1_500); // past the first check after arming
  fs.writeFileSync(paths.claudeSettings, '{ "b": 1 }\n');
  expect(await eventsAfter(5_000)).toEqual([{ kind: 'changed', path: paths.claudeSettings, hash: hashText('{ "b": 1 }\n') }]);
  await sleep(1_500);
  expect(events).toHaveLength(1);
}, 15_000);

test('a file the save created, with its .claude folder, is watched from then on', async () => {
  const local = path.join(project, '.claude/settings.local.json');
  await svc.api.openSettingsFile(local);
  expect(await svc.api.saveSettingsFile(local, '{}\n', null, false)).toMatchObject({ ok: true, created: true, createdDir: true });
  await sleep(400);
  expect(events).toEqual([]);
  fs.writeFileSync(local, '{ "a": 1 }\n');
  expect(await eventsAfter(1_000)).toEqual([{ kind: 'changed', path: local, hash: hashText('{ "a": 1 }\n') }]);
});

test('closing stops the events, and so does opening another file', async () => {
  await svc.api.openSettingsFile(paths.claudeSettings);
  await svc.api.closeSettingsFile();
  fs.writeFileSync(paths.claudeSettings, '{ "a": 1 }\n');
  await sleep(600);
  expect(events).toEqual([]);

  await svc.api.openSettingsFile(paths.claudeSettings);
  await svc.api.openSettingsFile(path.join(project, '.mcp.json'));
  fs.writeFileSync(paths.claudeSettings, '{ "a": 2 }\n');
  await sleep(600);
  expect(events).toEqual([]);
});

test('no file text reaches the console across a save', async () => {
  const seen: unknown[] = [];
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => void seen.push(...a));
  try {
    const f = await svc.api.openSettingsFile(paths.claudeSettings);
    await svc.api.saveSettingsFile(paths.claudeSettings, '{"env":{"TOKEN":"s3cret"}}', f.hash, false);
    await svc.api.saveSettingsFile(paths.claudeSettings, '{"env":{"TOKEN":"s3cret"', null, false);
    await sleep(300);
  } finally {
    vi.restoreAllMocks();
  }
  expect(JSON.stringify(seen.map(String))).not.toContain('s3cret');
});

// Two opens close together, or a close while an open is in flight: main watches what the window last asked for.
test('the latest open or close wins, whatever order the reads finish in', async () => {
  const user = paths.claudeSettings, mcp = path.join(project, '.mcp.json');
  const watched = () => (svc as unknown as { watched: { path: string } | null }).watched?.path ?? null;
  const read = fsp.readFile.bind(fsp);
  let release = () => {};
  vi.spyOn(fsp, 'readFile').mockImplementation((async (p: Parameters<typeof read>[0], ...a: unknown[]) => {
    if (p === user) await new Promise<void>((r) => (release = r));
    return (read as (...x: unknown[]) => Promise<unknown>)(p, ...a);
  }) as typeof fsp.readFile);

  const first = svc.api.openSettingsFile(user);
  await sleep(50);
  await svc.api.openSettingsFile(mcp);
  release();
  await first;
  expect(watched()).toBe(mcp);

  const again = svc.api.openSettingsFile(user);
  await sleep(50);
  await svc.api.closeSettingsFile();
  release();
  await again;
  expect(watched()).toBeNull();
});
