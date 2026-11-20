// Acceptance harness: runs the built app against a private tmux server and the stub `claude`.
// MOCK: tests/stubs/claude stands in for Claude Code, which can't run without an account (spec 7).
// tmux is real, on its own socket with no user config. Nothing here touches the user's real state:
// every SWITCHBOARD_* override points into a temp folder.
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, '../..');
const STUBS = path.join(REPO, 'tests/stubs');
const STUB = path.join(STUBS, 'claude');

// Loaded with `-r` before the app, so trayTitle() can read what the app last put in the menu bar.
const TRAY_HOOK = `const { Tray } = require('electron');
const setTitle = Tray.prototype.setTitle;
Tray.prototype.setTitle = function (title, ...rest) { globalThis.__acceptTrayTitle = title; return setTitle.call(this, title, ...rest); };
`;

export type Status = 'busy' | 'idle';

export interface StubSession {
  id: string;            // the Claude session UUID; the transcript is <id>.jsonl
  name: string;
  pid: number;           // the stub's pid, as `claude agents --json` reports it
  say(text: string): Promise<void>;               // appends an assistant text line to the transcript
  typeInTerminal(text: string): Promise<void>;    // appends a typed user line the app didn't send
  setStatus(status: Status): Promise<void>;       // what `claude agents --json` reports
  setScreen(name: string): Promise<void>;         // a file in tests/fixtures/screens, without .txt
  received(): Promise<string[]>;                  // messages that reached the pane, oldest first
}

export interface Accept {
  window: Page;          // the main window; replaced by restart()
  root: string;          // temp folder holding everything below
  stubState: string;     // STUB_STATE shared by the app and any `claude` the app starts itself
  addSession(name: string, opts?: { screen?: string; inTmux?: boolean }): Promise<StubSession>;
  panels(): Promise<Page[]>;
  trayTitle(): Promise<string>;
  tmux(...args: string[]): Promise<string>;       // runs tmux against the private server
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** A transcript left on disk by an ended session, for the first-launch import (spec 6.2). */
export interface SeedFile {
  name: string;          // the session name (custom-title and agent-name lines) and its folder under work/
  ageHours: number;      // how long ago its lines were written; the file's mtime matches the last one
  lines: string[];       // agent text messages, one assistant line each, a second apart
}

interface AgentRow { pid: number; cwd: string; kind: 'interactive'; startedAt: number; sessionId: string; name: string; status: Status }

async function waitFor(what: string, ok: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`harness: timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function transcriptLine(type: 'user' | 'assistant', text: string, s: { id: string; cwd: string }, at = new Date()): string {
  const common = { uuid: randomUUID(), timestamp: at.toISOString(), userType: 'external', entrypoint: 'cli',
    cwd: s.cwd, sessionId: s.id, version: '2.1.329', gitBranch: 'HEAD' };
  const line = type === 'assistant'
    ? { parentUuid: null, isSidechain: false, type,
        message: { model: 'claude-opus-5-5', id: `msg_accept_${randomUUID()}`, type: 'message', role: 'assistant',
          content: [{ type: 'text', text }], stop_reason: null },
        ...common }
    : { parentUuid: null, isSidechain: false, type, message: { role: 'user', content: text },
        permissionMode: 'bypassPermissions', origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human',
        ...common };
  return JSON.stringify(line) + '\n';
}

export async function launchAccept(opts: { remote?: boolean; seedProjects?: SeedFile[] } = {}): Promise<Accept> {
  if (opts.remote) throw new Error('harness: remote machines arrive with A4');

  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-accept-')));
  const dirs = { data: path.join(root, 'data'), projects: path.join(root, 'projects'), stub: path.join(root, 'stub'), work: path.join(root, 'work') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const sshConfig = path.join(root, 'ssh_config');
  const claudeSettings = path.join(root, 'claude-settings.json');
  fs.writeFileSync(sshConfig, '');          // no remote hosts in stage 1
  fs.writeFileSync(claudeSettings, '{}\n');
  const trayHook = path.join(root, 'tray-hook.cjs');
  fs.writeFileSync(trayHook, TRAY_HOOK);
  const agentsFile = path.join(dirs.stub, 'agents.json');
  const agents: AgentRow[] = [];
  const writeAgents = () => {
    fs.writeFileSync(agentsFile + '.tmp', JSON.stringify(agents, null, 2) + '\n');
    fs.renameSync(agentsFile + '.tmp', agentsFile);   // the stub never reads half a file
  };
  writeAgents();

  const socket = `switchboard-accept-${randomUUID().slice(0, 8)}`;
  const tmuxArgs = ['-L', socket, '-f', '/dev/null'];
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('SWITCHBOARD_') || ['TMUX', 'TMUX_PANE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'].includes(k)) continue;
    env[k] = v;
  }
  Object.assign(env, {
    PATH: `${STUBS}:${process.env.PATH ?? ''}`,
    STUB_STATE: dirs.stub,
    SWITCHBOARD_DATA_DIR: dirs.data,
    SWITCHBOARD_PROJECTS_DIR: dirs.projects,
    SWITCHBOARD_TMUX_ARGS: tmuxArgs.join(' '),
    SWITCHBOARD_SSH_CONFIG: sshConfig,
    SWITCHBOARD_CLAUDE_SETTINGS: claudeSettings,
    SWITCHBOARD_CLASSIFIER: 'off',            // never the real model (Ruling 11)
  });

  const tmux = async (...args: string[]) => (await run('tmux', [...tmuxArgs, ...args], { env })).stdout;
  // The server keeps the env above, so panes the app starts find the stub first on PATH.
  await tmux('start-server', ';', 'set-option', '-g', 'exit-empty', 'off');

  const loose: ChildProcess[] = [];
  let app: ElectronApplication | undefined;
  const launch = async () => {
    app = await electron.launch({ args: ['-r', trayHook, path.join(REPO, 'out/main/index.js')], cwd: REPO, env });
    acc.window = await app.firstWindow();
    await acc.window.waitForLoadState('domcontentloaded');
  };

  const acc: Accept = {
    window: undefined as unknown as Page,
    root,
    stubState: dirs.stub,
    tmux,

    async addSession(name, { screen = 'idle', inTmux = true } = {}) {
      const id = randomUUID();
      const cwd = path.join(dirs.work, name);
      const state = path.join(dirs.stub, 'sessions', name);
      const transcript = path.join(dirs.projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
      for (const d of [cwd, state, path.dirname(transcript)]) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(state, 'screen'), screen);
      fs.writeFileSync(transcript, '');
      const flags = ['--dangerously-skip-permissions', '--verbose', '--chrome'];

      let pid: number;
      if (inTmux) {
        await tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '50', '-c', cwd,
          '-e', `STUB_STATE=${state}`, '-e', `STUB_TRANSCRIPT=${transcript}`, STUB, ...flags);
        pid = Number((await tmux('display-message', '-p', '-t', name, '#{pane_pid}')).trim());
      } else {
        const child = spawn(STUB, flags, { cwd, env: { ...env, STUB_STATE: state, STUB_TRANSCRIPT: transcript },
          stdio: ['pipe', 'ignore', 'ignore'], detached: true });
        loose.push(child);
        pid = child.pid!;
      }
      await waitFor(`the stub in ${name} to start`, () => fs.existsSync(path.join(state, 'argv.log')));
      const row: AgentRow = { pid, cwd, kind: 'interactive', startedAt: Date.now(), sessionId: id, name, status: 'busy' };
      agents.push(row);
      writeAgents();

      const s = { id, cwd };
      return {
        id, name, pid,
        async say(text) { fs.appendFileSync(transcript, transcriptLine('assistant', text, s)); },
        async typeInTerminal(text) { fs.appendFileSync(transcript, transcriptLine('user', text, s)); },
        async setStatus(status) { row.status = status; writeAgents(); },
        async setScreen(n) { fs.writeFileSync(path.join(state, 'screen'), n); },
        async received() {
          const log = path.join(state, 'received.log');
          const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
          return text ? text.replace(/\n--\n$/, '').split('\n--\n') : [];
        },
      };
    },

    async panels() {
      return app!.windows().filter((w) => w !== acc.window && !w.isClosed());
    },

    async trayTitle() {
      return app!.evaluate(() => (globalThis as { __acceptTrayTitle?: string }).__acceptTrayTitle ?? '');
    },

    async restart() {
      await app!.close();
      await launch();
    },

    async close() {
      await app?.close().catch(() => {});
      for (const c of loose) if (c.pid && c.exitCode === null) { try { process.kill(-c.pid, 'SIGTERM'); } catch { /* already gone */ } }
      await tmux('kill-server').catch(() => {});
      fs.rmSync(path.join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid!()}`, socket), { force: true });   // tmux leaves it behind
      fs.rmSync(root, { recursive: true, force: true });
    },
  };

  // Writes transcripts before the first launch, dated ageHours ago, as an ended session leaves them (no agents.json row).
  const seedProjects = (files: SeedFile[]) => {
    for (const f of files) {
      const s = { id: randomUUID(), cwd: path.join(dirs.work, f.name) };
      const file = path.join(dirs.projects, s.cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${s.id}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const start = Date.now() - f.ageHours * 3_600_000;
      const at = (i: number) => new Date(start + i * 1000);
      const body = [JSON.stringify({ type: 'custom-title', customTitle: f.name, sessionId: s.id }) + '\n',
        JSON.stringify({ type: 'agent-name', agentName: f.name, sessionId: s.id }) + '\n',
        ...f.lines.map((text, i) => transcriptLine('assistant', text, s, at(i)))];
      fs.writeFileSync(file, body.join(''));
      const last = at(Math.max(f.lines.length - 1, 0));
      fs.utimesSync(file, last, last);
    }
  };
  if (opts.seedProjects) seedProjects(opts.seedProjects);

  await launch();
  return acc;
}
