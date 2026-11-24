import { describe, expect, it } from 'vitest';
import { groupFiles, pickProjectFile } from '../../../src/renderer/claude/list';
import type { SettingsFileRef } from '../../../src/shared/claude-settings';

const P = '/Users/me/Projects/demo';
const base = { provider: 'claude-code', machine: 'local', format: 'json', readOnly: false, exists: true } as const;
const proj = (name: string, ended = false) => ({ cwd: `${P}/${name}`, name, ended });
const projectFiles = (name: string, exists: [boolean, boolean, boolean], ended = false): SettingsFileRef[] => [
  { ...base, path: `${P}/${name}/.claude/settings.json`, kind: 'claude-project', scope: 'project', label: 'settings.json', subtitle: 'Shared: usually checked in', exists: exists[0], project: proj(name, ended) },
  { ...base, path: `${P}/${name}/.claude/settings.local.json`, kind: 'claude-local', scope: 'project', label: 'settings.local.json', subtitle: 'Only you', exists: exists[1], project: proj(name, ended) },
  { ...base, path: `${P}/${name}/.mcp.json`, kind: 'project-mcp', scope: 'project', label: '.mcp.json', subtitle: 'MCP servers: usually checked in', exists: exists[2], project: proj(name, ended) }
];
const REFS: SettingsFileRef[] = [
  { ...base, path: '/Library/Application Support/ClaudeCode/managed-settings.json', kind: 'managed', scope: 'managed', label: 'managed-settings.json', subtitle: 'Set by your organisation — read only', readOnly: true },
  { ...base, path: '/Users/me/.claude/settings.json', kind: 'claude-user', scope: 'user', label: 'settings.json', subtitle: '~/.claude/settings.json' },
  ...projectFiles('api-7a', [false, true, false]),
  ...projectFiles('docs-91', [false, false, false]),
  ...projectFiles('old-3d', [true, false, false], true),
  { ...base, provider: 'claude-desktop', path: '/Users/me/Library/Application Support/Claude-3p/configLibrary/a1.json', kind: 'claude-desktop', scope: 'desktop', label: 'Default', subtitle: 'a1.json', applied: true },
  { ...base, provider: 'claude-desktop', path: '/Users/me/Library/Application Support/Claude/claude_desktop_config.json', kind: 'desktop-mcp', scope: 'desktop-mcp', label: 'claude_desktop_config.json', subtitle: '~/Library/Application Support/Claude/' }
];

describe('groupFiles', () => {
  it('puts the groups in order, one per project, named after its agent', () => {
    const g = groupFiles(REFS, '');
    expect(g.map((x) => x.heading)).toEqual(['Organisation', 'User', 'Projects', 'Projects', 'Projects', 'Claude Desktop', 'MCP servers (Claude Desktop)']);
    expect(g.filter((x) => x.project).map((x) => x.project!.name)).toEqual(['api-7a', 'docs-91', 'old-3d']);
    expect(g[4].project!.ended).toBe(true);
    expect(g[2].files.map((f) => f.label)).toEqual(['settings.json', 'settings.local.json', '.mcp.json']);
  });

  it('filters by label, path or project name, case-insensitively, and drops empty groups', () => {
    const local = groupFiles(REFS, 'LOCAL');
    expect(local.flatMap((x) => x.files.map((f) => f.label))).toEqual(['settings.local.json', 'settings.local.json', 'settings.local.json']);
    const api = groupFiles(REFS, 'api-7a');
    expect(api).toHaveLength(1);
    expect(api[0].files).toHaveLength(3);
    expect(groupFiles(REFS, 'Default').map((x) => x.heading)).toEqual(['Claude Desktop']);
    expect(groupFiles(REFS, 'nothing like it')).toEqual([]);
  });
});

describe('pickProjectFile', () => {
  it('settings.local.json, then settings.json, then the project', () => {
    expect(pickProjectFile(REFS, `${P}/api-7a`)).toEqual({ path: `${P}/api-7a/.claude/settings.local.json` });
    expect(pickProjectFile(REFS, `${P}/old-3d`)).toEqual({ path: `${P}/old-3d/.claude/settings.json` });
    expect(pickProjectFile(REFS, `${P}/docs-91`)).toEqual({ project: `${P}/docs-91` });
  });
});
