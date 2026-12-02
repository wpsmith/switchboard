// The Claude settings editor's e2e fixture (plan Task 8): a FakeCore Snapshot with local agents api-7a, web-b8 and
// docs-91, a trashed old-3d and a remote infra-5e, plus every Claude settings file the editor lists, all under one
// temp folder. `env` points every SWITCHBOARD_* Claude path there, so no test reads the real ~/.claude, Claude
// Desktop's folders or the managed settings, and the schema is never fetched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE } from './app';
import type { Session, Snapshot } from '../../src/shared/types';

const REPO = path.resolve(import.meta.dirname, '../..');
const LOCAL = ['api-7a', 'web-b8', 'docs-91', 'old-3d'] as const;

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
function write(p: string, text: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

export interface ClaudeFixture {
  fixture: string;
  env: Record<string, string>;
  root: string;
  /** Paths the tests read and write. */
  paths: { user: string; managed: string; work: (agent: string) => string; desktopDir: string; desktopMcp: string };
}

/** noUser: no ~/.claude/ at all, as on a Mac where Claude Code hasn't run yet. */
export function claudeFixture(o: { managed?: boolean; noUser?: boolean } = {}): ClaudeFixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-claude-')));
  const work = (a: string) => path.join(root, 'work', a);
  const user = path.join(root, 'home/.claude/settings.json');
  const managed = path.join(root, 'managed/managed-settings.json');
  const desktopDir = path.join(root, 'desktop/configLibrary');
  const desktopMcp = path.join(root, 'desktop/claude_desktop_config.json');
  const projects = path.join(root, 'projects');

  for (const a of LOCAL) fs.mkdirSync(work(a), { recursive: true });
  if (o.noUser) fs.mkdirSync(path.dirname(path.dirname(user)), { recursive: true });
  else write(user, json({ permissions: { allow: ['Bash(npm test:*)'] } }));
  write(path.join(work('api-7a'), '.claude/settings.local.json'), json({ permissions: { allow: ['Bash(git status)'] } }));
  write(path.join(work('web-b8'), '.claude/settings.json'), json({ permissions: { deny: ['Read(./.env)'] } }));
  write(path.join(desktopDir, '_meta.json'), json({ appliedId: 'cfg-default', entries: [{ id: 'cfg-default', name: 'Default' }, { id: 'cfg-work', name: 'Work' }] }));
  write(path.join(desktopDir, 'cfg-default.json'), json({ preferences: {} }));
  write(desktopMcp, json({ mcpServers: {} }));
  if (o.managed) write(managed, json({ permissions: { deny: ['Bash(curl *)'] } }));
  // The permissions transcript (plan Task 5), moved to api-7a's folder.
  const transcript = fs.readFileSync(path.join(REPO, 'tests/fixtures/transcript-permissions.jsonl'), 'utf8').replaceAll('/Users/me/Projects/demo/api-7a', work('api-7a'));
  write(path.join(projects, work('api-7a').replace(/[^a-zA-Z0-9]/g, '-'), 's0000001-0000-4000-8000-000000000001.jsonl'), transcript);

  const snap = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as Snapshot & { threads: Record<string, unknown[]> };
  const now = Date.now();
  const session = (name: string, i: number, over: Partial<Session> = {}): Session => ({
    id: name, machine: 'local', name, cwd: work(name), transcriptPath: path.join(projects, `${name}.jsonl`), pid: null,
    status: 'idle', target: { kind: 'tmux', machine: 'local', pane: `%${i + 1}`, label: `${name}:0` } as Session['target'],
    muted: false, lastActivity: now - i * 60_000, ...over
  });
  snap.machines = [...snap.machines.filter((m) => m.id === 'local'), { id: 'build-box', label: 'build-box', state: 'connected', since: now - 3_600_000, enabled: true }];
  snap.sessions = [
    ...LOCAL.map((n, i) => session(n, i, n === 'old-3d' ? { trashedAt: now - 60_000, status: 'ended' } : {})),
    session('infra-5e', 5, { machine: 'build-box', cwd: '/home/me/infra', target: { kind: 'tmux', machine: 'build-box', pane: '%9', label: 'infra:0' } as Session['target'] })
  ];
  snap.asks = [];
  snap.todos = [];
  snap.reviews = [];
  snap.threads = Object.fromEntries(snap.sessions.map((s) => [s.id, []]));
  snap.settings = { ...snap.settings, hooksOffered: true, setupOffered: true };
  const fixture = path.join(root, 'snapshot.json');
  fs.writeFileSync(fixture, JSON.stringify(snap));

  const env = {
    SWITCHBOARD_CLAUDE_SETTINGS: user,
    SWITCHBOARD_CLAUDE_MANAGED: managed,
    SWITCHBOARD_DESKTOP_CONFIG_LIBRARY: desktopDir,
    SWITCHBOARD_DESKTOP_MCP: desktopMcp,
    SWITCHBOARD_PROJECTS_DIR: projects,
    SWITCHBOARD_SCHEMA_URL: '',
    SWITCHBOARD_SCHEMA_CATALOG_URL: '',
    SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://127.0.0.1:9'
  };
  return { fixture, env, root, paths: { user, managed, work, desktopDir, desktopMcp } };
}
