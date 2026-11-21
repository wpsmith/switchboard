import os from 'node:os';
import path from 'node:path';
import { defaultControlDir } from './exec/ssh';

export interface AppPaths {
  dataDir: string;
  dbPath: string;
  hookSock: string;
  sshDir: string;
  projectsDir: string;
  tmuxArgs: string[];
  sshConfig: string;
  claudeSettings: string;
  /** Holds settings.json and keybindings.json (spec 5.4). */
  userDir: string;
  settingsFile: string;
  keybindingsFile: string;
}

/** Where the app keeps and finds things. Each SWITCHBOARD_* variable is a test-only override (Global Constraints). */
export function appPaths(): AppPaths {
  const env = process.env;
  const home = os.homedir();
  const dataDir = env.SWITCHBOARD_DATA_DIR || path.join(home, 'Library/Application Support/Switchboard');
  const userDir = env.SWITCHBOARD_USER_DIR || path.join(dataDir, 'User');
  return {
    dataDir,
    dbPath: path.join(dataDir, 'inbox.db'),
    hookSock: path.join(dataDir, 'hook.sock'),
    sshDir: defaultControlDir(), // short /tmp path: macOS caps socket paths at 104 bytes (Ruling 14)
    projectsDir: env.SWITCHBOARD_PROJECTS_DIR || path.join(home, '.claude/projects'),
    tmuxArgs: (env.SWITCHBOARD_TMUX_ARGS ?? '').split(/\s+/).filter(Boolean),
    sshConfig: env.SWITCHBOARD_SSH_CONFIG || path.join(home, '.ssh/config'),
    claudeSettings: env.SWITCHBOARD_CLAUDE_SETTINGS || path.join(home, '.claude/settings.json'),
    userDir,
    settingsFile: path.join(userDir, 'settings.json'),
    keybindingsFile: path.join(userDir, 'keybindings.json')
  };
}
