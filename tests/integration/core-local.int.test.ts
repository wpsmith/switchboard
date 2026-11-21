// Core against a real, private local tmux server (tmux -L switchboard-test-<rand> -f /dev/null).
// tmux is already on the Mac, so no container is needed. MOCK: tests/stubs/claude stands in for the
// `claude` CLI (spec 7): it answers `claude agents --json` from $STUB_STATE/agents.json, and in the pane
// it records each submitted message and writes the typed user line to the transcript.
// MOCK: tests/stubs/herdr answers `herdr agent list` with no agents, so the user's real herdr is never read.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { LocalRunner } from '../../src/main/exec/runner';
import { Sender } from '../../src/main/send/sender';
import { AskDetector } from '../../src/main/asks/detector';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { tempSettings } from '../helpers/settings';

const SOCK = `switchboard-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const STUBS = path.resolve(__dirname, '../stubs');
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...args], { encoding: 'utf8' });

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
      runners: new Map([['local', runner]]),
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
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('ask, send, receipt and the ask closing round-trip in under 10 s', async () => {
    const t0 = Date.now();
    await until(() => core.snapshot().sessions.find((s) => s.id === id && s.target.kind === 'tmux'));
    fs.appendFileSync(transcript, JSON.stringify({
      parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'Which SMTP port should it use locally, 1025 or 2525?' }] },
      entrypoint: 'cli', cwd, sessionId: id
    }) + '\n');
    const ask = await until(() => core.snapshot().asks.find((a) => a.sessionId === id));
    const r = await core.api.answerOption(ask.id, 0);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Typed into tmux pane mailpit:0\.0 at \d\d:\d\d$/) });
    await until(() => fs.existsSync(path.join(state, 'received.log')) && fs.readFileSync(path.join(state, 'received.log'), 'utf8') === '1025\n--\n');
    const echo = await until(() => repo.thread(id).find((i) => i.kind === 'user' && i.text === '1025'));
    expect(echo).toMatchObject({ source: 'app', askId: ask.id });
    await until(() => repo.ask(ask.id)?.answerItemId === echo.id);
    expect(repo.ask(ask.id)?.state).toBe('answered');
    expect(core.snapshot().asks.filter((a) => a.state === 'open')).toEqual([]); // closed asks stay in the snapshot (T22)
    expect(repo.thread(id).some((i) => i.kind === 'receipt')).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});
