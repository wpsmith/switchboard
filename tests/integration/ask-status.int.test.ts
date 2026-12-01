// Ask for status (spec 5.2, 5.3) end to end: Core.askStatus against a real, private local tmux server
// (tmux -L switchboard-test-<rand> -f /dev/null), and against a remote machine with real sshd and tmux in a
// Testcontainers container (tests/integration/harness), reached over ssh through the harness's own config and key.
// MOCK: tests/stubs/claude stands in for the `claude` CLI in both (spec 7): it answers `claude agents --json` from
// $STUB_STATE/agents.json, and in the pane it records each submitted message in received.log and writes the typed
// user line (the echo) to the transcript. The agent's reply is a transcript line the test appends.
// MOCK: tests/stubs/herdr (first on PATH locally) answers `herdr agent list` with no agents.
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TMUX_DIR } from '../tmux-sweep';
import { Core } from '../../src/main/core';
import { LocalRunner } from '../../src/main/exec/runner';
import { SshRunner } from '../../src/main/exec/ssh';
import { Sender } from '../../src/main/send/sender';
import { AskDetector } from '../../src/main/asks/detector';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { DEFAULT_STATUS_PROMPT } from '../../src/shared/status';
import type { CommandRunner, MachineId } from '../../src/shared/types';
import { startHarness } from './harness/container';
import { tempSettings } from '../helpers/settings';

const STUBS = path.resolve(__dirname, '../stubs');
const HHMM = '\\d\\d:\\d\\d';

async function until<T>(f: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** For `ms`, checks `same` every 100 ms: a check that nothing happened needs a wait, but fails as soon as something does. */
async function stays(same: () => void, ms = 1000): Promise<void> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((res) => setTimeout(res, 100))) same();
  same();
}

function agentLine(id: string, cwd: string, text: string): string {
  return JSON.stringify({
    parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text }] }, entrypoint: 'cli', cwd, sessionId: id
  }) + '\n';
}

describe('Ask for status into a local tmux pane', () => {
  const SOCK = `switchboard-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const NAME = 'docs-91';
  const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...args], { encoding: 'utf8' });
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/sb-status-'));
  const state = path.join(root, 'stub');
  const cwd = path.join(root, 'work');
  const projectsDir = path.join(root, 'projects');
  const id = randomUUID();
  const transcript = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
  const received = path.join(state, 'received.log');
  const runner = new LocalRunner({
    env: { ...process.env, PATH: `${STUBS}:${process.env.PATH ?? ''}`, STUB_STATE: state },
    tmuxPrefix: ['-L', SOCK]
  });
  const repo = new Repo(openDb(':memory:'));
  const log = () => (fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : '');
  const pane = () => tmux('capture-pane', '-p', '-t', NAME);
  let core: Core;

  beforeAll(async () => {
    for (const d of [state, cwd, path.dirname(transcript)]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(transcript, '');
    tmux('new-session', '-d', '-s', NAME, '-x', '200', '-y', '50', '-c', cwd,
      `STUB_STATE='${state}' STUB_TRANSCRIPT='${transcript}' exec '${STUBS}/claude' --dangerously-skip-permissions`);
    const pid = Number(tmux('display-message', '-p', '-t', NAME, '#{pane_pid}').trim());
    await until(() => pane().includes('pa-fx-tmux ─'));
    fs.writeFileSync(path.join(state, 'agents.json'), JSON.stringify([
      { pid, cwd, kind: 'interactive', startedAt: Date.now(), sessionId: id, name: NAME, status: 'idle' }
    ]));
    core = new Core({
      repo,
      settings: tempSettings(root),
      runners: new Map([['local', runner]]),
      sender: new Sender({ runnerFor: () => runner, machineState: () => 'connected' }),
      detector: new AskDetector({ classify: null, minModelChars: 40, idGen: randomUUID }),
      classifier: { classify: async () => null, status: () => 'rules-only' },
      pollMs: 500,
      now: Date.now,
      projectsDir
    });
    await core.start();
    await until(() => core.snapshot().sessions.find((s) => s.id === id && s.target.kind === 'tmux'));
  });

  afterAll(async () => {
    await core?.stop();
    try { tmux('kill-server'); } catch { /* already gone */ }
    fs.rmSync(path.join(TMUX_DIR, SOCK), { force: true });   // tmux leaves the socket behind
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('types the default prompt; its echo is marked status and the reply update', async () => {
    const from = log().length;
    const r = await core.api.askStatus(id);
    expect(r).toMatchObject({ asked: true, receipt: expect.stringMatching(new RegExp(`^Asked for status at ${HHMM}\\. Typed into tmux pane ${NAME}:0\\.0\\.$`)) });
    await until(() => log().slice(from) === `${DEFAULT_STATUS_PROMPT}\n--\n`);
    const echo = await until(() => repo.thread(id).find((i) => i.kind === 'user' && i.text === DEFAULT_STATUS_PROMPT && i.mark === 'status'));
    expect(echo).toMatchObject({ source: 'app' });
    const reply = `Docs build is green; writing the index page now. ${randomUUID().slice(0, 8)}`;
    fs.appendFileSync(transcript, agentLine(id, cwd, reply));
    const item = await until(() => repo.thread(id).find((i) => i.kind === 'agent' && i.text === reply && i.mark === 'update'));
    const f = await until(() => core.snapshot().statusFacts[id]?.last?.itemId === item.id && core.snapshot().statusFacts[id]);
    expect(f).toMatchObject({ since: 0, last: { text: reply, asked: { itemId: echo.id, text: DEFAULT_STATUS_PROMPT } } });
    expect(f.pending).toBeUndefined();
  });

  test('a second ask within 5 minutes shows the recent update and types nothing', async () => {
    const before = { log: log(), pane: pane() };
    const r = await core.api.askStatus(id);
    expect(r).toMatchObject({ asked: false, shown: 'recent', update: { text: expect.stringContaining('Docs build is green') } });
    await stays(() => { // anything typed would have reached the stub within a second
      expect(log()).toBe(before.log);
      expect(pane()).toBe(before.pane);
    });
  });

  test('with reuse off and the agent idle since its update, it shows "unchanged" and types nothing', async () => {
    await core.api.updateSettings({ status: { reuseWithinMin: 0 } });
    await until(() => core.snapshot().statusFacts[id]?.idleAt !== undefined); // the poll saw it idle after the reply
    const before = { log: log(), pane: pane() };
    const r = await core.api.askStatus(id);
    expect(r).toMatchObject({ asked: false, shown: 'unchanged', update: { text: expect.stringContaining('Docs build is green') } });
    await stays(() => {
      expect(log()).toBe(before.log);
      expect(pane()).toBe(before.pane);
    });
  });
});

describe('Ask for status on a remote machine over ssh', () => {
  type Harness = Awaited<ReturnType<typeof startHarness>>;
  const FAKE = '/home/dev/.fake';
  const NAME = 'eval-runner-12';
  const HOST: MachineId = 'build-box'; // the harness's ssh alias, renamed in our copy of its config: the machine's label
  const CWD = `${FAKE}/work/${NAME}`;
  const STATE = `${FAKE}/sessions/${NAME}`;
  const root = fs.mkdtempSync('/tmp/sb-rst-'); // /tmp: macOS caps socket paths at 104 bytes
  const controlDir = path.join(root, 'ssh');
  const sshConfig = path.join(root, 'ssh_config');
  const id = randomUUID();
  const transcript = `${FAKE}/claude/projects/${CWD.replace(/[^a-zA-Z0-9]/g, '-')}/${id}.jsonl`;
  const repo = new Repo(openDb(':memory:'));
  let h: Harness;
  let core: Core;
  const received = () => h.exec(['sh', '-c', 'cat "$0" 2>/dev/null; true', `${STATE}/received.log`]);
  const machine = () => core.snapshot().machines.find((x) => x.id === HOST);

  beforeAll(async () => {
    h = await startHarness();
    fs.mkdirSync(controlDir, { mode: 0o700 });
    fs.writeFileSync(sshConfig, fs.readFileSync(h.configFile, 'utf8').replace(new RegExp(`^Host ${reEscape(h.host)}$`, 'm'), `Host ${HOST}`));
    await h.exec(['sh', '-c', 'mkdir -p "$0/claude/projects" "$1" "$2" "$(dirname "$3")" && ln -sfn "$0/claude" /home/dev/.claude && : > "$3"', FAKE, CWD, STATE, transcript]);
    await h.exec(['tmux', 'new-session', '-d', '-s', NAME, '-x', '200', '-y', '50', '-c', CWD,
      '-e', `STUB_STATE=${STATE}`, '-e', `STUB_TRANSCRIPT=${transcript}`, 'claude', '--dangerously-skip-permissions']);
    const pid = Number((await h.exec(['tmux', 'display-message', '-p', '-t', NAME, '#{pane_pid}'])).trim());
    await until(async () => (await h.exec(['tmux', 'capture-pane', '-p', '-t', NAME])).includes('pa-fx-tmux ─'));
    const agents = [{ pid, cwd: CWD, kind: 'interactive', startedAt: Date.now(), sessionId: id, name: NAME, status: 'idle' }];
    await h.exec(['sh', '-c', 'printf %s "$1" > "$0"', `${FAKE}/agents.json`, JSON.stringify(agents)]);

    const runners = new Map<MachineId, CommandRunner>([[HOST, new SshRunner({ host: HOST, controlDir, configFile: sshConfig })]]);
    core = new Core({
      repo,
      settings: tempSettings(root),
      runners,
      sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: () => machine()?.state ?? 'unreachable' }),
      detector: new AskDetector({ classify: null, minModelChars: 40, idGen: randomUUID }),
      classifier: { status: () => 'rules-only' },
      pollMs: 500,
      backoffMs: [1000, 2000],
      now: Date.now,
      projectsDir: path.join(root, 'projects')
    });
    await core.start();
    await until(() => core.snapshot().sessions.find((s) => s.id === id && s.target.kind === 'tmux'));
  }, 300_000);

  afterAll(async () => {
    await core?.stop();
    await h?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the round trip over ssh: prompt typed, echo marked status, reply update', async () => {
    const from = (await received()).length;
    const r = await core.api.askStatus(id);
    expect(r).toMatchObject({ asked: true, receipt: expect.stringMatching(new RegExp(`^Asked for status at ${HHMM}\\. Typed into tmux pane ${NAME}:0\\.0, over SSH\\.$`)) });
    await until(async () => (await received()).slice(from) === `${DEFAULT_STATUS_PROMPT}\n--\n`);
    await until(() => repo.thread(id).find((i) => i.kind === 'user' && i.text === DEFAULT_STATUS_PROMPT && i.mark === 'status'));
    const reply = `Eval run 12 is at 40 of 120 cases. ${randomUUID().slice(0, 8)}`;
    await h.exec(['sh', '-c', 'printf %s "$1" >> "$0"', transcript, agentLine(id, CWD, reply)]);
    const item = await until(() => repo.thread(id).find((i) => i.kind === 'agent' && i.text === reply && i.mark === 'update'));
    await until(() => core.snapshot().statusFacts[id]?.last?.itemId === item.id);
  });

  test('after the machine was unreachable, a second ask (reuse off) goes out fresh and says why', async () => {
    onTestFailed(() => h.unpause().catch(() => {}));
    await core.api.updateSettings({ status: { reuseWithinMin: 0 } });
    await h.pause();
    await until(() => machine()?.state !== 'connected', 30_000);
    await h.unpause();
    await until(() => machine()?.state === 'connected', 90_000);
    await until(() => core.snapshot().sessions.find((s) => s.id === id)?.status === 'idle');
    expect(core.snapshot().statusFacts[id]?.gap?.reason).toMatch(new RegExp(`^${HOST} was unreachable from ${HHMM} to ${HHMM}$`));
    const from = (await received()).length;
    const r = await core.api.askStatus(id);
    expect(r).toMatchObject({
      asked: true,
      receipt: expect.stringMatching(new RegExp(
        `^Asked for status at ${HHMM}\\. Typed into tmux pane ${NAME}:0\\.0, over SSH\\. Asked fresh: ${HOST} was unreachable from ${HHMM} to ${HHMM}, ` +
        `so Switchboard can't be sure ${NAME} did nothing since ${HHMM}\\.$`))
    });
    await until(async () => (await received()).slice(from) === `${DEFAULT_STATUS_PROMPT}\n--\n`);
  }, 180_000);
});
