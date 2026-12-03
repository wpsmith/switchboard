// appPaths(): real defaults, and every test-only override from the Global Constraints. No mocks.
import { afterEach, expect, test, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { appPaths } from '../../src/main/app-paths';
import { defaultControlDir } from '../../src/main/exec/ssh';

const VARS = [
  'SWITCHBOARD_DATA_DIR', 'SWITCHBOARD_PROJECTS_DIR', 'SWITCHBOARD_TMUX_ARGS', 'SWITCHBOARD_SSH_CONFIG', 'SWITCHBOARD_CLAUDE_SETTINGS', 'SWITCHBOARD_USER_DIR',
  'SWITCHBOARD_CLAUDE_MANAGED', 'SWITCHBOARD_DESKTOP_CONFIG_LIBRARY', 'SWITCHBOARD_DESKTOP_MCP', 'SWITCHBOARD_SCHEMA_URL', 'SWITCHBOARD_SCHEMA_CATALOG_URL',
  'SWITCHBOARD_CLI_BIN_DIRS', 'SWITCHBOARD_SHELL'
];
afterEach(() => { vi.unstubAllEnvs(); });

test('unset, it returns the real defaults', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  const home = os.homedir();
  const data = path.join(home, 'Library/Application Support/Switchboard');
  expect(appPaths()).toEqual({
    dataDir: data,
    dbPath: path.join(data, 'inbox.db'),
    hookSock: path.join(data, 'hook.sock'),
    cliSock: path.join(data, 'cli.sock'),
    cliBinDirs: ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local/bin'), path.join(home, 'bin')],
    shell: process.env.SHELL || '/bin/zsh',
    sshDir: defaultControlDir(`${process.execPath}\n${data}`),
    projectsDir: path.join(home, '.claude/projects'),
    tmuxArgs: [],
    sshConfig: path.join(home, '.ssh/config'),
    claudeSettings: path.join(home, '.claude/settings.json'),
    userDir: path.join(data, 'User'),
    settingsFile: path.join(data, 'User/settings.json'),
    keybindingsFile: path.join(data, 'User/keybindings.json'),
    claudeManaged: '/Library/Application Support/ClaudeCode/managed-settings.json',
    desktopConfigLibrary: path.join(home, 'Library/Application Support/Claude-3p/configLibrary'),
    desktopMcp: path.join(home, 'Library/Application Support/Claude/claude_desktop_config.json'),
    backupsDir: path.join(data, 'backups'),
    schemasDir: path.join(data, 'schemas'),
    insightsDb: path.join(data, 'insights.db'),
    cacheDir: path.join(home, 'Library/Caches/Switchboard'),
    test: false,
    schemaUrl: 'https://json.schemastore.org/claude-code-settings.json',
    schemaCatalogUrl: 'https://www.schemastore.org/api/json/catalog.json'
  });
});

test('with each override set, it returns the override', () => {
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/sb/data');
  vi.stubEnv('SWITCHBOARD_PROJECTS_DIR', '/tmp/sb/projects');
  vi.stubEnv('SWITCHBOARD_TMUX_ARGS', '-L switchboard-accept-1  -f /dev/null');
  vi.stubEnv('SWITCHBOARD_SSH_CONFIG', '/tmp/sb/ssh_config');
  vi.stubEnv('SWITCHBOARD_CLAUDE_SETTINGS', '/tmp/sb/settings.json');
  vi.stubEnv('SWITCHBOARD_USER_DIR', '/tmp/sb/user');
  vi.stubEnv('SWITCHBOARD_CLAUDE_MANAGED', '/tmp/sb/managed.json');
  vi.stubEnv('SWITCHBOARD_DESKTOP_CONFIG_LIBRARY', '/tmp/sb/configLibrary');
  vi.stubEnv('SWITCHBOARD_DESKTOP_MCP', '/tmp/sb/desktop.json');
  vi.stubEnv('SWITCHBOARD_SCHEMA_URL', 'http://127.0.0.1:9/schema.json');
  vi.stubEnv('SWITCHBOARD_SCHEMA_CATALOG_URL', 'http://127.0.0.1:9/catalog.json');
  vi.stubEnv('SWITCHBOARD_CLI_BIN_DIRS', '/tmp/sb/bin1:/tmp/sb/bin2');
  vi.stubEnv('SWITCHBOARD_SHELL', '/bin/bash');
  expect(appPaths()).toEqual({
    dataDir: '/tmp/sb/data',
    dbPath: '/tmp/sb/data/inbox.db',
    hookSock: '/tmp/sb/data/hook.sock',
    cliSock: '/tmp/sb/data/cli.sock',
    cliBinDirs: ['/tmp/sb/bin1', '/tmp/sb/bin2'],
    shell: '/bin/bash',
    sshDir: defaultControlDir(`${process.execPath}\n/tmp/sb/data`),
    projectsDir: '/tmp/sb/projects',
    tmuxArgs: ['-L', 'switchboard-accept-1', '-f', '/dev/null'],
    sshConfig: '/tmp/sb/ssh_config',
    claudeSettings: '/tmp/sb/settings.json',
    userDir: '/tmp/sb/user',
    settingsFile: '/tmp/sb/user/settings.json',
    keybindingsFile: '/tmp/sb/user/keybindings.json',
    claudeManaged: '/tmp/sb/managed.json',
    desktopConfigLibrary: '/tmp/sb/configLibrary',
    desktopMcp: '/tmp/sb/desktop.json',
    backupsDir: '/tmp/sb/data/backups',
    schemasDir: '/tmp/sb/data/schemas',
    insightsDb: '/tmp/sb/data/insights.db',
    cacheDir: '/tmp/sb/data/cache',
    test: true,
    schemaUrl: 'http://127.0.0.1:9/schema.json',
    schemaCatalogUrl: 'http://127.0.0.1:9/catalog.json'
  });
});

test('the User folder follows the data folder when it is not set itself', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/sb/data');
  expect(appPaths().settingsFile).toBe('/tmp/sb/data/User/settings.json');
});

// The test guard (Global Constraints): with SWITCHBOARD_DATA_DIR set, no Claude path is the real one.
const CLAUDE_PATHS = ['claudeSettings', 'claudeManaged', 'desktopConfigLibrary', 'desktopMcp', 'projectsDir'] as const;

test('with only the data folder set, every Claude path moves under <data>/test-home and nothing is fetched', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/x');
  const p = appPaths();
  for (const k of CLAUDE_PATHS) expect(p[k].startsWith('/tmp/x/test-home/'), k).toBe(true);
  expect(p.claudeSettings).toBe('/tmp/x/test-home/.claude/settings.json');
  expect(p.claudeManaged).toBe('/tmp/x/test-home/Library/Application Support/ClaudeCode/managed-settings.json');
  expect(p.desktopConfigLibrary).toBe('/tmp/x/test-home/Library/Application Support/Claude-3p/configLibrary');
  expect(p.desktopMcp).toBe('/tmp/x/test-home/Library/Application Support/Claude/claude_desktop_config.json');
  expect(p.projectsDir).toBe('/tmp/x/test-home/.claude/projects');
  expect(p.sshConfig).toBe('/tmp/x/test-home/.ssh/config'); // not a Claude path, but no test may read the real host names
  expect(p.schemaUrl).toBe('');
  expect(p.schemaCatalogUrl).toBe('');
  expect(p.cliBinDirs).toEqual([]); // no test links the command into a real PATH folder
});

test('with the data folder set, no path resolves to the real home or the real managed file', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/x');
  const home = os.homedir();
  const { tmuxArgs: _t, cliBinDirs: _b, test: t, ...rest } = appPaths(); // cliBinDirs is [] here (test above)
  expect(t).toBe(true);
  for (const [k, v] of Object.entries(rest)) {
    if (v === '') continue;
    expect(v.startsWith(home + '/') || v === home, `${k}: ${v}`).toBe(false);
    expect(v.startsWith('/Library/'), `${k}: ${v}`).toBe(false);
  }
});

test('an explicit override wins over the guard', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/x');
  vi.stubEnv('SWITCHBOARD_CLAUDE_MANAGED', '/tmp/y/managed.json');
  vi.stubEnv('SWITCHBOARD_SCHEMA_URL', 'http://127.0.0.1:9/schema.json');
  const p = appPaths();
  expect(p.claudeManaged).toBe('/tmp/y/managed.json');
  expect(p.schemaUrl).toBe('http://127.0.0.1:9/schema.json');
  expect(p.desktopMcp.startsWith('/tmp/x/test-home/')).toBe(true);
});
