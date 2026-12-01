// Acceptance harness: runs the built app against a private tmux server and the stub `claude`.
// MOCK: tests/stubs/claude stands in for Claude Code, which can't run without an account (spec 7).
// MOCK: tests/stubs/lavish-axi stands in for Lavish Editor; addReview() serves the review page itself (spec 7).
// tmux is real, on its own socket with no user config. Nothing here touches the user's real state:
// every SWITCHBOARD_* override points into a temp folder.
// With { remote: true }, it also starts the Testcontainers sshd + tmux box (tests/integration/harness, real sshd and
// tmux; its `claude` and `lavish-axi` are the same kind of MOCK stand-ins) and reaches it as host `testbox`
// through an ssh config of its own, with a per-run key. The box's ~/.claude is a link into ~/.fake, so everything
// the harness writes there stays under ~/.fake and /tmp, and changes() can show what anything else wrote.
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { startHarness } from '../integration/harness/container';
import { killTmux, sweepTmux, tmuxSocket } from '../tmux-sweep';

const run = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, '../..');
const STUBS = path.join(REPO, 'tests/stubs');
export const STUB = path.join(STUBS, 'claude');
// The test PATH: the stubs first, and no folder that holds any other `claude` (the real one is in ~/.local/bin), so
// nothing the app or a pane runs can reach a real Claude Code.
export const TEST_PATH = [STUBS, ...(process.env.PATH ?? '').split(':')
  .filter((d) => d && d !== STUBS && !fs.existsSync(path.join(d, 'claude')))].join(':');
const LAVISH_LIST = fs.readFileSync(path.join(REPO, 'tests/fixtures/lavish-list.txt'), 'utf8');
const LAVISH_POLL = fs.readFileSync(path.join(REPO, 'tests/fixtures/lavish-poll.txt'), 'utf8');
// A ceiling, not a sleep: a busy Mac (load 100+) has taken seconds just to start the stub's bash.
export const STUB_READY_MS = 15_000;
const LAVISH_FIXTURE_FILE = '/private/tmp/pa-fx/review.html';   // the captured review's path, swapped for ours
/** The bundled terminal command's Node entry, built by `npm run build` (spec 5.6). */
export const CLI = path.join(REPO, 'out/cli/switchboard.js');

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
  sayApiError(text: string): Promise<void>;       // appends an API error line, as Claude Code writes one when a turn fails
  // appends an assistant tool_use line and the user tool_result line that answers it, as Claude Code writes a tool run
  sayToolRun(name: string, input: object, output: string): Promise<void>;
  typeInTerminal(text: string): Promise<void>;    // appends a typed user line the app didn't send
  setStatus(status: Status): Promise<void>;       // what `claude agents --json` reports
  setScreen(name: string): Promise<void>;         // a file in tests/fixtures/screens, without .txt
  received(): Promise<string[]>;                  // messages that reached the pane, oldest first
  // An assistant line with one tool_use block, then a user line with its tool_result; mode is the user line's
  // permissionMode, 'default' unless given.
  toolUse(name: string, input: Record<string, unknown>, result: 'ok' | 'rejected', mode?: string): Promise<void>;
}

export interface ReviewOpts {
  file: string;                   // a file name; the page is written to <session folder>/.lavish/<file>
  sessionName: string | null;     // the live session (from addSession) that ran lavish-axi on it, or null
  listening: boolean;             // an agent is polling for feedback (listing `listener` agent-listener vs none)
  notes: string[];                // freeform notes queued and not yet delivered; `lavish-axi poll` hands them over once
  lastSessionUuid?: string;       // with sessionName null: an ended session's transcript ran lavish-axi on the file
}

export interface Review {
  file: string;          // absolute path, as the listing shows it
  title: string;         // the page's <title> (the file name without .html)
  url: string;           // the page, served on a local port as Lavish serves it: http://127.0.0.1:<port>/session/<id>
}

/** The remote machine `testbox`: a container with real sshd and tmux, user dev (launchAccept({ remote: true })). */
export interface Remote {
  host: 'testbox';
  exec(cmd: string[]): Promise<string>;           // as dev in the container; throws on a non-zero exit
  tmux(...args: string[]): Promise<string>;       // the container's default tmux server, where its sessions run
  pause(): Promise<void>;                         // freezes the container: ssh to it hangs, as to a stopped instance
  unpause(): Promise<void>;
  changes(): Promise<string[]>;                   // paths written since launch, outside ~/.fake, /tmp, /proc, /sys, /dev, /run and /var/log
}

export interface Accept {
  window: Page;          // the main window; replaced by restart()
  electronApp(): ElectronApplication;             // the running app, for checks in main; replaced by restart()
  root: string;          // temp folder holding everything below
  stubState: string;     // STUB_STATE shared by the app and any `claude` the app starts itself
  remote?: Remote;       // with { remote: true }
  // machine 'testbox' runs the stub in tmux on the container; its say() etc. work while the container is paused.
  addSession(name: string, opts?: { screen?: string; inTmux?: boolean; machine?: 'testbox' }): Promise<StubSession>;
  // For a review of a testbox session, the page is served in the container on 127.0.0.1:4387, as Lavish serves it,
  // and the returned url is that remote one.
  addReview(opts: ReviewOpts): Promise<Review>;   // serves the page and adds it to the `lavish-axi` listing
  webViews(): Promise<string[]>;                  // URLs of the app's attached web views (webview tags, WebContentsViews)
  panels(): Promise<Page[]>;
  trayTitle(): Promise<string>;
  tmux(...args: string[]): Promise<string>;       // runs tmux against the private server
  // Runs the bundled CLI with the app's env (so it finds <data>/cli.sock); cwd defaults to root. Never throws on exit codes.
  runCli(argv: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }>;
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

async function waitFor(what: string, ok: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`harness: timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// An assistant Bash call running lavish-axi on the file, as in tests/fixtures/transcript-lavish.jsonl.
function lavishCallLine(file: string, s: { id: string; cwd: string }, at = new Date()): string {
  return JSON.stringify({ parentUuid: null, isSidechain: false, type: 'assistant',
    message: { model: 'claude-opus-5-5', id: `msg_accept_${randomUUID()}`, type: 'message', role: 'assistant',
      content: [{ type: 'tool_use', id: `toolu_accept_${randomUUID()}`, name: 'Bash',
        input: { command: `LAVISH_AXI_NO_OPEN=1 lavish-axi ${file}`, description: 'Open review page in Lavish Editor without launching browser' } }],
      stop_reason: 'tool_use' },
    uuid: randomUUID(), timestamp: at.toISOString(), userType: 'external', entrypoint: 'cli',
    cwd: s.cwd, sessionId: s.id, version: '2.1.329', gitBranch: 'HEAD' }) + '\n';
}

// An API error as Claude Code writes it: a synthetic assistant message flagged isApiErrorMessage (home feed spec 5.8).
function apiErrorLine(text: string, s: { id: string; cwd: string }, at = new Date()): string {
  return JSON.stringify({ parentUuid: null, isSidechain: false, type: 'assistant',
    message: { id: randomUUID(), model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', stop_sequence: '',
      type: 'message', content: [{ type: 'text', text }] },
    error: 'overloaded', isApiErrorMessage: true,
    uuid: randomUUID(), timestamp: at.toISOString(), userType: 'external', entrypoint: 'cli',
    cwd: s.cwd, sessionId: s.id, version: '2.1.329', gitBranch: 'HEAD' }) + '\n';
}

// A tool run as Claude Code writes it (tests/fixtures/transcript-lavish.jsonl): the assistant's tool_use line, then
// the user line holding its tool_result, linked by tool_use_id and sourceToolAssistantUUID.
function toolRunLines(name: string, input: object, output: string, s: { id: string; cwd: string }, at = new Date()): string {
  const common = { userType: 'external', entrypoint: 'cli', cwd: s.cwd, sessionId: s.id, version: '2.1.329', gitBranch: 'HEAD' };
  const callUuid = randomUUID(), toolId = `toolu_accept_${randomUUID()}`;
  const call = { parentUuid: null, isSidechain: false, type: 'assistant',
    message: { model: 'claude-opus-5-5', id: `msg_accept_${randomUUID()}`, type: 'message', role: 'assistant',
      content: [{ type: 'tool_use', id: toolId, name, input }], stop_reason: 'tool_use' },
    uuid: callUuid, timestamp: at.toISOString(), ...common };
  const result = { parentUuid: callUuid, isSidechain: false, type: 'user',
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: output, is_error: false }] },
    uuid: randomUUID(), timestamp: new Date(at.getTime() + 1).toISOString(),
    toolUseResult: { stdout: output, stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
    sourceToolAssistantUUID: callUuid, ...common };
  return JSON.stringify(call) + '\n' + JSON.stringify(result) + '\n';
}

// Claude Code's text for a tool use the user turned down at the permission prompt.
const REJECTED_TEXT = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

// A tool_use line and its tool_result line, for the permission insights' transcript scan.
function toolUseLines(name: string, input: Record<string, unknown>, result: 'ok' | 'rejected', mode: string,
  s: { id: string; cwd: string }, at = new Date()): string {
  const common = () => ({ uuid: randomUUID(), timestamp: at.toISOString(), userType: 'external', entrypoint: 'cli',
    cwd: s.cwd, sessionId: s.id, version: '2.1.329', gitBranch: 'HEAD' });
  const id = `toolu_accept_${randomUUID()}`;
  const use = { parentUuid: null, isSidechain: false, type: 'assistant',
    message: { model: 'claude-opus-5-5', id: `msg_accept_${randomUUID()}`, type: 'message', role: 'assistant',
      content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' },
    ...common() };
  const rejected = result === 'rejected';
  const res = { parentUuid: null, isSidechain: false, type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: rejected ? REJECTED_TEXT : 'ok', ...(rejected ? { is_error: true } : {}) }] },
    permissionMode: mode, ...common() };
  return JSON.stringify(use) + '\n' + JSON.stringify(res) + '\n';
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

// The box's paths. Under ~/.fake, so it's all on the volume execBeside shares.
const FAKE = '/home/dev/.fake';
const MARKER = '/tmp/switchboard-accept-marker';
const LAVISH_PORT = 4387;   // Lavish's own port (findings §3); the app reaches it through a tunnel (spec 6.7)
// Serves one page as Lavish does: argv[1] is the path, argv[2] the file, read on each request.
const LAVISH_SERVER = `import http.server, sys
page, path = sys.argv[1], sys.argv[2]
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != page:
            self.send_response(404); self.end_headers(); return
        body = open(path, 'rb').read()
        self.send_response(200); self.send_header('content-type', 'text/html; charset=utf-8')
        self.send_header('content-length', str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
http.server.HTTPServer(('127.0.0.1', ${LAVISH_PORT}), H).serve_forever()
`;

type Box = Awaited<ReturnType<typeof startHarness>>;

async function startRemote(sshConfig: string): Promise<{ box: Box; remote: Remote }> {
  const box = await startHarness({ beside: true });
  try {
    fs.writeFileSync(sshConfig, fs.readFileSync(box.configFile, 'utf8').replace(/^Host .*$/m, 'Host testbox'));
    await box.exec(['sh', '-c', `mkdir -p ${FAKE}/claude/projects ${FAKE}/work ${FAKE}/sessions && ln -s ${FAKE}/claude /home/dev/.claude`
      + ` && echo '[]' > ${FAKE}/agents.json && touch ${MARKER}`]);
  } catch (e) {
    await box.stop();
    throw e;
  }
  const prune = ['/proc', '/sys', '/dev', '/run', '/tmp', '/var/log', FAKE].map((p) => `-path ${p}`).join(' -o ');
  const remote: Remote = {
    host: 'testbox',
    exec: (cmd) => box.exec(cmd),
    tmux: (...args) => box.exec(['tmux', ...args]),
    pause: () => box.pause(),
    unpause: () => box.unpause(),
    async changes() {
      // dev can't read every folder, so find's exit code is ignored; what dev can't read, the app (as dev) can't write.
      const out = await box.exec(['sh', '-c', `find / \\( ${prune} \\) -prune -o -newer ${MARKER} -print 2>/dev/null; true`]);
      return out.split('\n').filter(Boolean);
    },
  };
  return { box, remote };
}

export async function launchAccept(opts: { remote?: boolean; seedProjects?: SeedFile[] } = {}): Promise<Accept> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-accept-')));
  const dirs = { data: path.join(root, 'data'), projects: path.join(root, 'projects'), stub: path.join(root, 'stub'), work: path.join(root, 'work') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const sshConfig = path.join(root, 'ssh_config');
  const claudeSettings = path.join(root, 'claude-settings.json');
  fs.writeFileSync(sshConfig, '');          // no remote hosts unless { remote: true }
  const { box, remote } = opts.remote ? await startRemote(sshConfig) : { box: undefined, remote: undefined };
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

  await sweepTmux();   // servers and sockets a crashed run left behind
  const socket = tmuxSocket('switchboard-accept-');
  const tmuxArgs = ['-L', socket, '-f', '/dev/null'];
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('SWITCHBOARD_') || ['TMUX', 'TMUX_PANE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'].includes(k)) continue;
    env[k] = v;
  }
  Object.assign(env, {
    PATH: TEST_PATH,
    SHELL: '/bin/sh',                         // tmux's default-shell: no zsh rc files in panes
    STUB_STATE: dirs.stub,
    SWITCHBOARD_DATA_DIR: dirs.data,
    SWITCHBOARD_PROJECTS_DIR: dirs.projects,
    SWITCHBOARD_TMUX_ARGS: tmuxArgs.join(' '),
    SWITCHBOARD_SSH_CONFIG: sshConfig,
    SWITCHBOARD_CLAUDE_SETTINGS: claudeSettings,
    SWITCHBOARD_CLASSIFIER: 'off',            // never the real model (Ruling 11)
    SWITCHBOARD_BACKGROUND: '1',              // never take focus from the user's apps
    // Claude settings editor: paths that don't exist, so no real managed, Desktop or MCP file is ever listed.
    SWITCHBOARD_CLAUDE_MANAGED: path.join(root, 'absent', 'managed-settings.json'),
    SWITCHBOARD_DESKTOP_CONFIG_LIBRARY: path.join(root, 'absent', 'configLibrary'),
    SWITCHBOARD_DESKTOP_MCP: path.join(root, 'absent', 'claude_desktop_config.json'),
    SWITCHBOARD_SCHEMA_URL: '',                          // the bundled schema; nothing is fetched
    SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://127.0.0.1:9',   // the discard port: no model answers
  });

  const tmux = async (...args: string[]) => (await run('tmux', [...tmuxArgs, ...args], { env })).stdout;
  // The server keeps the env above, so panes the app starts find the stub first on PATH.
  await tmux('start-server', ';', 'set-option', '-g', 'exit-empty', 'off', ';', 'set-option', '-g', 'default-shell', '/bin/sh');

  const loose: ChildProcess[] = [];
  // addSession's sessions, by name; remote ones run on testbox.
  const live = new Map<string, { id: string; cwd: string; transcript: string; remote: boolean }>();
  const servers: http.Server[] = [];
  type Row = { file: string; url: string; listening: boolean; notes: string[] };
  const reviews: Row[] = [];
  const remoteReviews: Row[] = [];
  // Rebuilds the listing from the capture, swapping its one row for ours.
  // ponytail: rewritten whole on each addReview, so it drops the stub's after-poll edit of earlier rows; fine for one review per test.
  const listing = (rs: Row[]) => {
    const rows = rs.map((r) => `  ${r.file},${r.notes.length ? 'feedback' : 'open'},"${r.url}",${r.notes.length},${r.listening ? 'agent-listener' : 'none'}\n`);
    return LAVISH_LIST.replace(/^sessions\[\d+\](\{[^}]*\}):\n(?:  .*\n)*/m, (_, cols: string) => `sessions[${rows.length}]${cols}:\n${rows.join('')}`);
  };
  const writeListing = () => {
    const file = path.join(dirs.stub, 'lavish-list.txt');
    fs.writeFileSync(file + '.tmp', listing(reviews));
    fs.renameSync(file + '.tmp', file);
  };
  // Files on testbox, written from beside it, so they work while it's paused. Content goes as an argument, not through a shell.
  const remoteWrite = (file: string, text: string) => box!.execBeside(['sh', '-c', 'printf %s "$1" > "$0.tmp" && mv "$0.tmp" "$0"', file, text]);
  const remoteAppend = (file: string, text: string) => box!.execBeside(['sh', '-c', 'printf %s "$1" >> "$0"', file, text]);
  const remoteAgents: AgentRow[] = [];
  const writeRemoteAgents = () => remoteWrite(`${FAKE}/agents.json`, JSON.stringify(remoteAgents, null, 2) + '\n');
  let app: ElectronApplication | undefined;
  const launch = async () => {
    app = await electron.launch({ args: ['-r', trayHook, path.join(REPO, 'out/main/index.js')], cwd: REPO, env });
    acc.window = await app.firstWindow();
    await acc.window.waitForLoadState('domcontentloaded');
    await acc.window.locator('html[data-keys-ready]').waitFor({ state: 'attached' }); // the first shortcut mustn't race the bindings
  };

  const acc: Accept = {
    window: undefined as unknown as Page,
    root,
    stubState: dirs.stub,
    tmux,
    remote,
    electronApp: () => app!,

    async runCli(argv, cwd = root) {
      // 30 s: the CLI itself gives up after 15 s without the socket (plan: Global Constraints).
      return run(process.execPath, [CLI, ...argv], { cwd, env, timeout: 30_000 })
        .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }))
        .catch((e: { code?: number | string; stdout?: string; stderr?: string; message: string }) =>
          ({ code: typeof e.code === 'number' ? e.code : -1, stdout: e.stdout ?? '', stderr: e.stderr || e.message }));
    },

    async addSession(name, { screen = 'idle', inTmux = true, machine } = {}) {
      if (machine) return addRemoteSession(name, screen);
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
      // Ready, not just started: the app types only once the pane shows Claude's screen (spec 6.5), and a send made
      // before then is held, never retried. So wait for the stub's ready mark and for tmux to show what it drew.
      await waitFor(`the stub in ${name} to be ready`, () => fs.existsSync(path.join(state, 'ready')), STUB_READY_MS);
      if (inTmux) await waitFor(`the pane ${name} to show the stub's screen`,
        async () => (await tmux('capture-pane', '-p', '-t', name)).trim() !== '', STUB_READY_MS);
      const row: AgentRow = { pid, cwd, kind: 'interactive', startedAt: Date.now(), sessionId: id, name, status: 'busy' };
      agents.push(row);
      writeAgents();

      const s = { id, cwd };
      live.set(name, { id, cwd, transcript, remote: false });
      return {
        id, name, pid,
        async say(text) { fs.appendFileSync(transcript, transcriptLine('assistant', text, s)); },
        async sayApiError(text) { fs.appendFileSync(transcript, apiErrorLine(text, s)); },
        async sayToolRun(name, input, output) { fs.appendFileSync(transcript, toolRunLines(name, input, output, s)); },
        async typeInTerminal(text) { fs.appendFileSync(transcript, transcriptLine('user', text, s)); },
        async setStatus(status) { row.status = status; writeAgents(); },
        async setScreen(n) { fs.writeFileSync(path.join(state, 'screen'), n); },
        async received() {
          const log = path.join(state, 'received.log');
          const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
          return text ? text.replace(/\n--\n$/, '').split('\n--\n') : [];
        },
        async toolUse(tool, input, result, mode) { fs.appendFileSync(transcript, toolUseLines(tool, input, result, mode ?? 'default', s)); },
      };
    },

    async addReview({ file: name, sessionName, listening, notes, lastSessionUuid }) {
      const owner = sessionName === null ? undefined : live.get(sessionName);
      if (sessionName !== null && !owner) throw new Error(`harness: addReview: no session ${sessionName}`);
      if (owner?.remote) return addRemoteReview(name, owner, listening, notes);
      const cwd = owner?.cwd ?? path.join(dirs.work, lastSessionUuid ? `ended-${lastSessionUuid.slice(0, 8)}` : 'no-session');
      const file = path.join(cwd, '.lavish', name);
      const title = path.basename(name, '.html');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><p>Accept review page.</p></body></html>\n`);

      const page = `/session/${randomBytes(8).toString('hex')}`;
      const server = http.createServer((req, res) => {
        if (req.url !== page) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
      });
      servers.push(server);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${page}`;

      if (owner) fs.appendFileSync(owner.transcript, lavishCallLine(file, owner));
      else if (lastSessionUuid) {
        // Left on disk by a session that ended a day ago, as seedProjects writes them (no agents.json row).
        const s = { id: lastSessionUuid, cwd };
        const transcript = path.join(dirs.projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${s.id}.jsonl`);
        fs.mkdirSync(path.dirname(transcript), { recursive: true });
        const at = new Date(Date.now() - 24 * 3_600_000);
        const tag = path.basename(cwd);
        fs.writeFileSync(transcript, [JSON.stringify({ type: 'custom-title', customTitle: tag, sessionId: s.id }) + '\n',
          JSON.stringify({ type: 'agent-name', agentName: tag, sessionId: s.id }) + '\n', lavishCallLine(file, s, at)].join(''));
        fs.utimesSync(transcript, at, at);
      }

      if (notes.length) {
        // ponytail: one poll file, so the last review given notes is the only one whose notes a poll returns.
        const prompts = notes.map((n) => `  "",${JSON.stringify(n)},"",message,Freeform message\n`).join('');
        fs.writeFileSync(path.join(dirs.stub, 'lavish-poll.txt'), LAVISH_POLL.replaceAll(LAVISH_FIXTURE_FILE, file)
          .replace(/^prompts\[\d+\](\{[^}]*\}):\n(?:  .*\n)*/m, (_, cols: string) => `prompts[${notes.length}]${cols}:\n${prompts}`));
      }
      reviews.push({ file, url, listening, notes });
      writeListing();
      return { file, title, url };
    },

    async webViews() {
      // A WebContentsView's contents report type 'window', so it's told from a window's own page by owning no window.
      return app!.evaluate(({ webContents, BrowserWindow }) => {
        const pages = new Set(BrowserWindow.getAllWindows().map((b) => b.webContents));
        return webContents.getAllWebContents()
          .filter((w) => w.getType() === 'webview' || w.getType() === 'browserView' || (w.getType() === 'window' && !pages.has(w)))
          .map((w) => w.getURL());
      });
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
      await box?.stop().catch(() => {});
      for (const s of servers) s.close();
      for (const c of loose) if (c.pid && c.exitCode === null) { try { process.kill(-c.pid, 'SIGTERM'); } catch { /* already gone */ } }
      await killTmux(socket);
      fs.rmSync(root, { recursive: true, force: true });
    },
  };

  async function addRemoteSession(name: string, screen: string): Promise<StubSession> {
    if (!box) throw new Error('harness: machine testbox needs launchAccept({ remote: true })');
    const id = randomUUID();
    const cwd = `${FAKE}/work/${name}`;
    const state = `${FAKE}/sessions/${name}`;
    const transcript = `${FAKE}/claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${id}.jsonl`;   // ~/.claude/projects/...
    await box.exec(['sh', '-c', 'mkdir -p "$0" "$1" "$(dirname "$2")" && printf %s "$3" > "$1/screen" && : > "$2"', cwd, state, transcript, screen]);
    await box.exec(['tmux', 'new-session', '-d', '-s', name, '-x', '120', '-y', '50', '-c', cwd,
      '-e', `STUB_STATE=${state}`, '-e', `STUB_TRANSCRIPT=${transcript}`, 'claude', '--dangerously-skip-permissions', '--verbose', '--chrome']);
    const pid = Number((await box.exec(['tmux', 'display-message', '-p', '-t', name, '#{pane_pid}'])).trim());
    const end = Date.now() + STUB_READY_MS;
    while ((await box.exec(['sh', '-c', `test -f ${state}/ready && tmux capture-pane -p -t "$0" | grep -q . && echo yes; true`, name])).trim() !== 'yes') {
      if (Date.now() > end) throw new Error(`harness: timed out waiting for the stub in ${name} to start on testbox`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const row: AgentRow = { pid, cwd, kind: 'interactive', startedAt: Date.now(), sessionId: id, name, status: 'busy' };
    remoteAgents.push(row);
    await writeRemoteAgents();

    const s = { id, cwd };
    live.set(name, { id, cwd, transcript, remote: true });
    return {
      id, name, pid,
      async say(text) { await remoteAppend(transcript, transcriptLine('assistant', text, s)); },
      async sayApiError(text) { await remoteAppend(transcript, apiErrorLine(text, s)); },
      async sayToolRun(name, input, output) { await remoteAppend(transcript, toolRunLines(name, input, output, s)); },
      async typeInTerminal(text) { await remoteAppend(transcript, transcriptLine('user', text, s)); },
      async setStatus(status) { row.status = status; await writeRemoteAgents(); },
      async setScreen(n) { await remoteWrite(`${state}/screen`, n); },
      async received() {
        const text = await box.execBeside(['sh', '-c', 'cat "$0" 2>/dev/null; true', `${state}/received.log`]);
        return text ? text.replace(/\n--\n$/, '').split('\n--\n') : [];
      },
      async toolUse(tool, input, result, mode) { await remoteAppend(transcript, toolUseLines(tool, input, result, mode ?? 'default', s)); },
    };
  }

  // ponytail: one Lavish port per box, so one remote review per test.
  async function addRemoteReview(name: string, owner: { id: string; cwd: string; transcript: string }, listening: boolean, notes: string[]): Promise<Review> {
    if (notes.length) throw new Error('harness: queued notes on a remote review are not supported yet');
    if (remoteReviews.length) throw new Error('harness: one remote review per test');
    const file = `${owner.cwd}/.lavish/${name}`;
    const title = path.basename(name, '.html');
    const page = `/session/${randomBytes(8).toString('hex')}`;
    await box!.exec(['sh', '-c', 'mkdir -p "$(dirname "$0")" && printf %s "$1" > "$0"', file,
      `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><p>Served on testbox.</p></body></html>\n`]);
    await box!.exec(['sh', '-c', 'nohup python3 -c "$0" "$1" "$2" >/dev/null 2>&1 &', LAVISH_SERVER, page, file]);
    const end = Date.now() + 5000;
    while ((await box!.exec(['sh', '-c', `python3 -c 'import socket; socket.create_connection(("127.0.0.1", ${LAVISH_PORT}))' 2>/dev/null && echo up; true`])).trim() !== 'up') {
      if (Date.now() > end) throw new Error('harness: the review server on testbox did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
    const url = `http://127.0.0.1:${LAVISH_PORT}${page}`;
    await remoteAppend(owner.transcript, lavishCallLine(file, owner));
    remoteReviews.push({ file, url, listening, notes });
    await remoteWrite(`${FAKE}/lavish-list.txt`, listing(remoteReviews));
    return { file, title, url };
  }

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

  try {
    await launch();
  } catch (e) {
    await acc.close();   // don't leave the tmux server or the container behind
    throw e;
  }
  return acc;
}
