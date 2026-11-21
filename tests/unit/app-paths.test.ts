// appPaths(): real defaults, and every test-only override from the Global Constraints. No mocks.
import { afterEach, expect, test, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { appPaths } from '../../src/main/app-paths';
import { defaultControlDir } from '../../src/main/exec/ssh';

const VARS = ['SWITCHBOARD_DATA_DIR', 'SWITCHBOARD_PROJECTS_DIR', 'SWITCHBOARD_TMUX_ARGS', 'SWITCHBOARD_SSH_CONFIG', 'SWITCHBOARD_CLAUDE_SETTINGS', 'SWITCHBOARD_USER_DIR'];
afterEach(() => { vi.unstubAllEnvs(); });

test('unset, it returns the real defaults', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  const home = os.homedir();
  const data = path.join(home, 'Library/Application Support/Switchboard');
  expect(appPaths()).toEqual({
    dataDir: data,
    dbPath: path.join(data, 'inbox.db'),
    hookSock: path.join(data, 'hook.sock'),
    sshDir: defaultControlDir(),
    projectsDir: path.join(home, '.claude/projects'),
    tmuxArgs: [],
    sshConfig: path.join(home, '.ssh/config'),
    claudeSettings: path.join(home, '.claude/settings.json'),
    userDir: path.join(data, 'User'),
    settingsFile: path.join(data, 'User/settings.json'),
    keybindingsFile: path.join(data, 'User/keybindings.json')
  });
});

test('with each override set, it returns the override', () => {
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/sb/data');
  vi.stubEnv('SWITCHBOARD_PROJECTS_DIR', '/tmp/sb/projects');
  vi.stubEnv('SWITCHBOARD_TMUX_ARGS', '-L switchboard-accept-1  -f /dev/null');
  vi.stubEnv('SWITCHBOARD_SSH_CONFIG', '/tmp/sb/ssh_config');
  vi.stubEnv('SWITCHBOARD_CLAUDE_SETTINGS', '/tmp/sb/settings.json');
  vi.stubEnv('SWITCHBOARD_USER_DIR', '/tmp/sb/user');
  expect(appPaths()).toEqual({
    dataDir: '/tmp/sb/data',
    dbPath: '/tmp/sb/data/inbox.db',
    hookSock: '/tmp/sb/data/hook.sock',
    sshDir: defaultControlDir(),
    projectsDir: '/tmp/sb/projects',
    tmuxArgs: ['-L', 'switchboard-accept-1', '-f', '/dev/null'],
    sshConfig: '/tmp/sb/ssh_config',
    claudeSettings: '/tmp/sb/settings.json',
    userDir: '/tmp/sb/user',
    settingsFile: '/tmp/sb/user/settings.json',
    keybindingsFile: '/tmp/sb/user/keybindings.json'
  });
});

test('the User folder follows the data folder when it is not set itself', () => {
  for (const v of VARS) vi.stubEnv(v, undefined);
  vi.stubEnv('SWITCHBOARD_DATA_DIR', '/tmp/sb/data');
  expect(appPaths().settingsFile).toBe('/tmp/sb/data/User/settings.json');
});
