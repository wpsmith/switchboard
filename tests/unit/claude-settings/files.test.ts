// The settings file list (spec 5.1, plan Task 2), on a temp tree. Nothing here touches a real Claude file.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppPaths } from '../../../src/main/app-paths';
import { claudeCodeProvider, claudeDesktopProvider, listSettingsFiles, projectsOf } from '../../../src/main/claude-settings/files';
import type { Session } from '../../../src/shared/types';

let tmp: string, paths: AppPaths;

const session = (o: Partial<Session> & Pick<Session, 'id' | 'name' | 'cwd'>): Session => ({
  machine: 'local', transcriptPath: '', pid: null, status: 'idle', target: { kind: 'none' }, muted: false, lastActivity: 1, ...o
});
const touch = (p: string, text = '{}') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-files-'));
  const home = path.join(tmp, 'home');
  paths = {
    claudeSettings: path.join(home, '.claude/settings.json'),
    claudeManaged: path.join(tmp, 'managed/managed-settings.json'),
    desktopConfigLibrary: path.join(home, 'configLibrary'),
    desktopMcp: path.join(home, 'Claude/claude_desktop_config.json')
  } as AppPaths;
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('project grouping: distinct local folders, named after the newest session, ended when every session is gone', () => {
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
  const got = projectsOf([
    session({ id: '1', name: 'api-7a', cwd: a, lastActivity: 10 }),
    session({ id: '2', name: 'docs-91', cwd: a, lastActivity: 20, trashedAt: 30 }),
    session({ id: '3', name: 'old-3d', cwd: b, lastActivity: 5, trashedAt: 6 }),
    session({ id: '4', name: 'web-b8', cwd: b, lastActivity: 1, status: 'ended' }),
    session({ id: '5', name: 'infra-5e', cwd: path.join(tmp, 'remote'), machine: 'box' })
  ]);
  expect(got).toEqual([
    { cwd: a, name: 'docs-91', ended: false },
    { cwd: b, name: 'old-3d', ended: true }
  ]);
});

test('missing files: each project lists all three, the missing ones at exists: false', async () => {
  const cwd = path.join(tmp, 'demo');
  touch(path.join(cwd, '.claude/settings.json'));
  const p = claudeCodeProvider({ paths, sessions: async () => [session({ id: '1', name: 'api-7a', cwd })] });
  const refs = (await p.list('local')).filter((r) => r.scope === 'project');
  expect(refs.map((r) => [path.relative(cwd, r.path), r.kind, r.subtitle, r.exists])).toEqual([
    ['.claude/settings.json', 'claude-project', 'Shared: usually checked in', true],
    ['.claude/settings.local.json', 'claude-local', 'Only you', false],
    ['.mcp.json', 'project-mcp', 'MCP servers: usually checked in', false]
  ]);
  for (const r of refs) {
    expect(r).toMatchObject({ provider: 'claude-code', machine: 'local', readOnly: false, format: 'json', project: { cwd, name: 'api-7a', ended: false } });
  }
  expect(refs.map((r) => r.label)).toEqual(['settings.json', 'settings.local.json', '.mcp.json']);
});

test('the user file is always listed; projects are sorted by name', async () => {
  const p = claudeCodeProvider({
    paths,
    sessions: async () => [session({ id: '1', name: 'web-b8', cwd: path.join(tmp, 'w') }), session({ id: '2', name: 'api-7a', cwd: path.join(tmp, 'x') })]
  });
  const refs = await p.list('local');
  expect(refs[0]).toMatchObject({ kind: 'claude-user', scope: 'user', path: paths.claudeSettings, label: 'settings.json', exists: false, readOnly: false });
  expect([...new Set(refs.filter((r) => r.project).map((r) => r.project!.name))]).toEqual(['api-7a', 'web-b8']);
});

test('managed: present gives a read-only ref first; absent gives none', async () => {
  const p = claudeCodeProvider({ paths, sessions: async () => [] });
  expect((await p.list('local')).some((r) => r.kind === 'managed')).toBe(false);
  touch(paths.claudeManaged);
  const refs = await p.list('local');
  expect(refs[0]).toMatchObject({ kind: 'managed', scope: 'managed', readOnly: true, exists: true, label: 'managed-settings.json', subtitle: 'Set by your organisation — read only' });
});

test('Desktop: the configurations in _meta.json, in its order, and nothing else', async () => {
  const dir = paths.desktopConfigLibrary;
  touch(path.join(dir, '_meta.json'), JSON.stringify({ appliedId: 'A', entries: [{ id: 'A', name: 'Default' }, { id: 'B', name: 'Work' }] }));
  touch(path.join(dir, 'A.json'));
  touch(path.join(dir, 'C.json'));
  touch(path.join(dir, '.DS_Store'), '');
  const refs = await claudeDesktopProvider({ paths }).list('local');
  expect(refs.map((r) => [r.label, r.path, r.kind, r.scope, r.exists, r.applied])).toEqual([
    ['Default', path.join(dir, 'A.json'), 'claude-desktop', 'desktop', true, true],
    ['Work', path.join(dir, 'B.json'), 'claude-desktop', 'desktop', false, false]
  ]);
  for (const r of refs) expect(r).toMatchObject({ provider: 'claude-desktop', readOnly: false, format: 'json' });
});

test('Desktop: no folder or an unreadable _meta.json hides the group; an id that is not a plain name is skipped', async () => {
  expect(await claudeDesktopProvider({ paths }).list('local')).toEqual([]);
  touch(path.join(paths.desktopConfigLibrary, '_meta.json'), '{ not json');
  expect(await claudeDesktopProvider({ paths }).list('local')).toEqual([]);
  touch(path.join(paths.desktopConfigLibrary, '_meta.json'), JSON.stringify({ entries: [{ id: '../../x', name: 'Evil' }, { id: 'B', name: 'Work' }] }));
  expect((await claudeDesktopProvider({ paths }).list('local')).map((r) => r.label)).toEqual(['Work']);
});

test('MCP: claude_desktop_config.json is listed only when present', async () => {
  const p = claudeDesktopProvider({ paths });
  expect(await p.list('local')).toEqual([]);
  touch(paths.desktopMcp);
  expect(await p.list('local')).toEqual([
    expect.objectContaining({ kind: 'desktop-mcp', scope: 'desktop-mcp', label: 'claude_desktop_config.json', exists: true, readOnly: false, format: 'json' })
  ]);
});

test('the whole list comes in group order, and listing reads no file but _meta.json', async () => {
  const cwd = path.join(tmp, 'demo');
  touch(paths.claudeManaged);
  touch(paths.claudeSettings);
  touch(paths.desktopMcp);
  touch(path.join(cwd, '.claude/settings.local.json'));
  const readJson = vi.fn(() => ({ appliedId: 'A', entries: [{ id: 'A', name: 'Default' }] }));
  const readFile = vi.spyOn(fs, 'readFileSync');
  const refs = await listSettingsFiles([
    claudeDesktopProvider({ paths, readJson }),
    claudeCodeProvider({ paths, sessions: async () => [session({ id: '1', name: 'api-7a', cwd })] })
  ]);
  expect(refs.map((r) => r.scope)).toEqual(['managed', 'user', 'project', 'project', 'project', 'desktop', 'desktop-mcp']);
  expect(readJson.mock.calls).toEqual([[path.join(paths.desktopConfigLibrary, '_meta.json')]]);
  expect(readFile).not.toHaveBeenCalled();
  readFile.mockRestore();
});

test('schemaFor is null in this phase', async () => {
  const p = claudeCodeProvider({ paths, sessions: async () => [] });
  expect(await p.schemaFor((await p.list('local'))[0])).toBeNull();
});
