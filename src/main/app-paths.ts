import os from 'node:os';
import path from 'node:path';
import { defaultControlDir } from './exec/ssh';

export interface AppPaths {
  dataDir: string;
  dbPath: string;
  hookSock: string;
  /** The `switchboard` command's socket (spec 5.6). */
  cliSock: string;
  /** Where the command may be linked, in order (spec 5.5); none in tests unless set. */
  cliBinDirs: string[];
  /** The shell for the PATH and conflict checks. */
  shell: string;
  sshDir: string;
  projectsDir: string;
  tmuxArgs: string[];
  sshConfig: string;
  claudeSettings: string;
  /** Holds settings.json and keybindings.json (spec 5.4). */
  userDir: string;
  settingsFile: string;
  keybindingsFile: string;
  claudeManaged: string;
  /** Claude Desktop's configurations: `_meta.json` plus one `<id>.json` each (spec 5.1). */
  desktopConfigLibrary: string;
  desktopMcp: string;
  backupsDir: string;
  schemasDir: string;
  insightsDb: string;
  /** Downloads in progress (setup spec 3.6); under the data folder in tests. */
  cacheDir: string;
  /** A test run (SWITCHBOARD_DATA_DIR set): nothing is looked up or fetched on its own. */
  test: boolean;
  /** '' means "don't fetch". */
  schemaUrl: string;
  schemaCatalogUrl: string;
}

/** Where the app keeps and finds things. Each SWITCHBOARD_* variable is a test-only override (Global Constraints). */
export function appPaths(): AppPaths {
  const env = process.env;
  const home = os.homedir();
  const dataDir = env.SWITCHBOARD_DATA_DIR || path.join(home, 'Library/Application Support/Switchboard');
  const userDir = env.SWITCHBOARD_USER_DIR || path.join(dataDir, 'User');
  // The test guard: every test sets SWITCHBOARD_DATA_DIR and the real app never does, so in tests each
  // Claude path (and the SSH config) without its own override lands under <data>/test-home/, and nothing is fetched.
  const test = !!env.SWITCHBOARD_DATA_DIR;
  const claudeHome = test ? path.join(dataDir, 'test-home') : home;
  const root = test ? claudeHome : '/';
  const url = (v: string | undefined, real: string) => v ?? (test ? '' : real);
  return {
    dataDir,
    dbPath: path.join(dataDir, 'inbox.db'),
    hookSock: path.join(dataDir, 'hook.sock'),
    cliSock: path.join(dataDir, 'cli.sock'),
    cliBinDirs: (env.SWITCHBOARD_CLI_BIN_DIRS ?? (test ? '' : `/opt/homebrew/bin:/usr/local/bin:${home}/.local/bin:${home}/bin`)).split(':').filter(Boolean),
    shell: env.SWITCHBOARD_SHELL || env.SHELL || '/bin/zsh',
    sshDir: defaultControlDir(`${process.execPath}\n${dataDir}`), // short /tmp path: macOS caps socket paths at 104 bytes (Ruling 14)
    projectsDir: env.SWITCHBOARD_PROJECTS_DIR || path.join(claudeHome, '.claude/projects'),
    tmuxArgs: (env.SWITCHBOARD_TMUX_ARGS ?? '').split(/\s+/).filter(Boolean),
    sshConfig: env.SWITCHBOARD_SSH_CONFIG || path.join(claudeHome, '.ssh/config'), // under test-home in tests too: no test reads the real host names
    claudeSettings: env.SWITCHBOARD_CLAUDE_SETTINGS || path.join(claudeHome, '.claude/settings.json'),
    userDir,
    settingsFile: path.join(userDir, 'settings.json'),
    keybindingsFile: path.join(userDir, 'keybindings.json'),
    claudeManaged: env.SWITCHBOARD_CLAUDE_MANAGED || path.join(root, 'Library/Application Support/ClaudeCode/managed-settings.json'),
    desktopConfigLibrary: env.SWITCHBOARD_DESKTOP_CONFIG_LIBRARY || path.join(claudeHome, 'Library/Application Support/Claude-3p/configLibrary'),
    desktopMcp: env.SWITCHBOARD_DESKTOP_MCP || path.join(claudeHome, 'Library/Application Support/Claude/claude_desktop_config.json'),
    backupsDir: path.join(dataDir, 'backups'),
    schemasDir: path.join(dataDir, 'schemas'),
    insightsDb: path.join(dataDir, 'insights.db'),
    cacheDir: test ? path.join(dataDir, 'cache') : path.join(home, 'Library/Caches/Switchboard'),
    test,
    schemaUrl: url(env.SWITCHBOARD_SCHEMA_URL, 'https://json.schemastore.org/claude-code-settings.json'),
    schemaCatalogUrl: url(env.SWITCHBOARD_SCHEMA_CATALOG_URL, 'https://www.schemastore.org/api/json/catalog.json')
  };
}
