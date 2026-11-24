// Core against a real, private local tmux server (tmux -L switchboard-test-<rand> -f /dev/null).
// tmux is already on the Mac, so no container is needed. MOCK: tests/stubs/claude stands in for the
// `claude` CLI (spec 7): it answers `claude agents --json` from $STUB_STATE/agents.json, and in the pane
// it records each submitted message and writes the typed user line to the transcript.
// MOCK: tests/stubs/herdr answers `herdr agent list` with no agents, so the user's real herdr is never read.
// MOCK: osascript is caught before it runs, so Show in terminal never opens a window; the line it would type runs
// through /bin/sh as a control-mode client instead (tmux -C: no pty, no window), and must really attach.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TMUX_DIR } from '../tmux-sweep';
import { Core } from '../../src/main/core';
import { LocalRunner } from '../../src/main/exec/runner';
import { Sender } from '../../src/main/send/sender';
import { AskDetector } from '../../src/main/asks/detector';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { tempSettings } from '../helpers/settings';
import { LocalRunner as Runner } from '../../src/main/exec/runner';
import { shellLine } from '../../src/main/exec/quote';
import { tmuxAttachArgv } from '../../src/main/notify/terminal';
import type { CommandRunner } from '../../src/shared/types';

const SOCK = `switchboard-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const STUBS = path.resolve(__dirname, '../stubs');
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...args], { encoding: 'utf8' });

/**
 * Runs a Show in terminal line through /bin/sh with tmux in control mode (-C after the command word, the rest as
 * generated): a client with no pty or window. Ending its stdin detaches it. (`script` would need a tty for stdin.)
 */
function attach(line: string, cwd?: string): { detach(): Promise<void> } {
  expect(line.startsWith('tmux ')).toBe(true);
  const p = spawn('/bin/sh', ['-c', `tmux -C ${line.slice('tmux '.length)}`], { cwd, stdio: ['pipe', 'ignore', 'ignore'] });
  const done = new Promise<void>((r) => p.on('close', () => r()));
  return { detach: () => (p.stdin?.end(), done) };
}
const clients = (session: string) =>
  tmux('list-clients', '-F', '#{client_session}|#{window_index}|#{pane_id}').split('\n').filter((l) => l.startsWith(`${session}|`));

async function until<T>(f: () => T | undefined | null | false, ms = 10_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('Core with real local tmux', () => {
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/sb-core-'));
  const state = path.join(root, 'stub');
  const cwd = path.join(root, 'work');
  const projectsDir = path.join(root, 'projects');
  const id = randomUUID();
  const transcript = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  const runner = new LocalRunner({
    env: { ...process.env, PATH: `${STUBS}:${process.env.PATH ?? ''}`, STUB_STATE: state },
    tmuxPrefix: ['-L', SOCK]
  });
  const opened: string[][] = [];
  beforeEach(() => { opened.length = 0; }); // the osascript calls of this attempt only, so a retry starts clean
  const local: CommandRunner = {
    machine: 'local',
    run: async (argv, opts) => (argv[0] === 'osascript' ? (opened.push(argv), { code: 0, stdout: '', stderr: '' }) : runner.run(argv, opts)),
    stream: (argv, onData) => runner.stream(argv, onData),
    terminalArgv: (argv) => runner.terminalArgv(argv)
  };
  const repo = new Repo(openDb(':memory:'));
  let core: Core;

  beforeAll(async () => {
    for (const d of [state, cwd, path.dirname(transcript)]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(transcript, '');
    tmux('new-session', '-d', '-s', 'mailpit', '-x', '200', '-y', '50', '-c', cwd,
      `STUB_STATE='${state}' STUB_TRANSCRIPT='${transcript}' exec '${STUBS}/claude' --dangerously-skip-permissions`);
    const pid = Number(tmux('display-message', '-p', '-t', 'mailpit', '#{pane_pid}').trim());
    await until(() => tmux('capture-pane', '-p', '-t', 'mailpit').includes('pa-fx-tmux ─'));
    fs.writeFileSync(path.join(state, 'agents.json'), JSON.stringify([
      { pid, cwd, kind: 'interactive', startedAt: Date.now(), sessionId: id, name: 'mailpit', status: 'busy' }
    ]));
    core = new Core({
      repo,
      settings: tempSettings(root),
      runners: new Map([['local', local]]),
      appInstalled: (app) => app === 'iterm',
      sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected' }),
      detector: new AskDetector({ classify: null, minModelChars: 40, idGen: randomUUID }),
      classifier: { classify: async () => null, status: () => 'rules-only' },
      pollMs: 500,
      now: Date.now,
      projectsDir
    });
    await core.start();
  });

  afterAll(async () => {
    await core?.stop();
    try { tmux('kill-server'); } catch { /* already gone */ }
    fs.rmSync(path.join(TMUX_DIR, SOCK), { force: true });   // tmux leaves the socket behind
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('ask, send, receipt and the ask closing round-trip in under 10 s', async () => {
    const t0 = Date.now();
    // Retry-safe: this attempt's ask (the open one), its own echo, and only what the stub received from here on.
    const received = path.join(state, 'received.log');
    const from = fs.existsSync(received) ? fs.statSync(received).size : 0;
    await until(() => core.snapshot().sessions.find((s) => s.id === id && s.target.kind === 'tmux'));
    fs.appendFileSync(transcript, JSON.stringify({
      parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'Which SMTP port should it use locally, 1025 or 2525?' }] },
      entrypoint: 'cli', cwd, sessionId: id
    }) + '\n');
    const ask = await until(() => core.snapshot().asks.find((a) => a.sessionId === id && a.state === 'open'));
    const r = await core.api.answerOption(ask.id, 0);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Typed into tmux pane mailpit:0\.0 at \d\d:\d\d$/) });
    await until(() => fs.existsSync(received) && fs.readFileSync(received).subarray(from).toString('utf8') === '1025\n--\n');
    const echo = await until(() => repo.thread(id).find((i) => i.kind === 'user' && i.text === '1025' && i.askId === ask.id));
    expect(echo).toMatchObject({ source: 'app', askId: ask.id });
    await until(() => repo.ask(ask.id)?.answerItemId === echo.id);
    expect(repo.ask(ask.id)?.state).toBe('answered');
    expect(core.snapshot().asks.filter((a) => a.state === 'open')).toEqual([]); // closed asks stay in the snapshot (T22)
    expect(repo.thread(id).some((i) => i.kind === 'receipt')).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  test('Show in terminal with no client opens a window whose line really attaches to the pane; with one, it focuses', async () => {
    const s = await until(() => core.snapshot().sessions.find((x) => x.id === id && x.target.kind === 'tmux'));
    const pane = s.target.kind === 'tmux' ? s.target.pane : '';
    tmux('new-window', '-t', '=mailpit', 'sleep 600'); // the current window is now another one
    await core.api.focusTerminal(id);
    expect(opened).toHaveLength(1);
    const line = opened[0][3];
    expect(line).toBe(`tmux '-L' '${SOCK}' 'attach-session' '-t' '=mailpit' ';' 'select-window' '-t' '${pane}' ';' 'select-pane' '-t' '${pane}'`);
    const t = attach(line);
    try {
      expect(await until(() => clients('mailpit')[0])).toBe(`mailpit|0|${pane}`);
      await core.api.focusTerminal(id); // a client shows it now: no second window
      expect(opened).toHaveLength(1);
    } finally {
      await t.detach();
    }
    expect(clients('mailpit')).toEqual([]);
  });
});

describe('a Show in terminal line for a hostile session name', () => {
  const NAME = `it's; $(touch PWN1) \`touch PWN2\` "q" & | > PWN3`;
  const dir = fs.realpathSync(fs.mkdtempSync('/tmp/sb-term-'));

  beforeAll(() => {
    tmux('new-session', '-d', '-s', NAME, '-x', '80', '-y', '24', '-c', dir, 'sleep 600');
    tmux('new-window', '-t', `=${NAME}`, '-c', dir, 'sleep 600');
  });
  afterAll(() => {
    try { tmux('kill-session', '-t', `=${NAME}`); } catch { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('attaches to that session and pane in a pty, and nothing in the name runs', async () => {
    const pane = tmux('display-message', '-p', '-t', `=${NAME}:0`, '#{pane_id}').trim();
    const line = shellLine(new Runner({ tmuxPrefix: ['-L', SOCK] }).terminalArgv(tmuxAttachArgv(NAME, pane)));
    const t = attach(line, dir);
    try {
      expect(await until(() => clients(NAME)[0])).toBe(`${NAME}|0|${pane}`);
    } finally {
      await t.detach();
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
