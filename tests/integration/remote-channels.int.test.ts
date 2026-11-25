// Six sessions on one remote host (final review Important 8): every session holds a `tail -F` channel on the
// shared connection, and polls and screen reads open more. The container's sshd has MaxSessions 10, set
// explicitly in the harness Dockerfile. Over it, a channel open is refused and ssh quietly falls back to a
// connection of its own ("disabling multiplexing"): through SSM that's a slow new session each time, and the
// poll and probe can time out, so the machine flaps. So: no channel is ever refused (spec 6.8).
// WatchedSsh is the real SshRunner; it only records what ssh printed to stderr.
// Real sshd and tmux in a Testcontainers container (tests/integration/harness).
// MOCK: the container's `claude` (tests/stubs/claude) stands in for the `claude` CLI (spec 7).
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Core, type NotifyRequest } from '../../src/main/core';
import { SshRunner } from '../../src/main/exec/ssh';
import { Sender } from '../../src/main/send/sender';
import { AskDetector } from '../../src/main/asks/detector';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import type { CommandRunner, MachineId, RunResult } from '../../src/shared/types';
import { startHarness } from './harness/container';
import { tempSettings } from '../helpers/settings';

type Harness = Awaited<ReturnType<typeof startHarness>>;

const FAKE = '/home/dev/.fake';
const N = 6;

const stderrs: string[] = [];
class WatchedSsh extends SshRunner {
  override async run(argv: string[], opts?: { input?: string | Uint8Array; timeoutMs?: number }): Promise<RunResult> {
    const r = await super.run(argv, opts);
    stderrs.push(r.stderr);
    return r;
  }
  override stream(argv: string[], onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    const s = super.stream(argv, onData);
    void s.done.then((r) => stderrs.push(r.stderr));
    return s;
  }
  override prober(): SshRunner {
    return Object.setPrototypeOf(super.prober(), WatchedSsh.prototype);
  }
}

async function until<T>(f: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('six sessions on one remote host', () => {
  let h: Harness;
  let core: Core;
  const root = fs.mkdtempSync('/tmp/sb-chn-'); // /tmp: macOS caps socket paths at 104 bytes
  const repo = new Repo(openDb(':memory:'));
  const notes: NotifyRequest[] = [];
  const sessions = Array.from({ length: N }, (_, i) => {
    const name = `s${i}`, cwd = `${FAKE}/work/${name}`, id = randomUUID();
    return { name, cwd, id, state: `${FAKE}/sessions/${name}`, transcript: `${FAKE}/claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${id}.jsonl` };
  });
  let host: MachineId;
  const line = (s: (typeof sessions)[number], text: string) =>
    JSON.stringify({
      parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text }] }, entrypoint: 'cli', cwd: s.cwd, sessionId: s.id
    }) + '\n';

  beforeAll(async () => {
    h = await startHarness();
    host = h.host;
    const agents = [];
    for (const s of sessions) {
      await h.exec(['sh', '-c', 'mkdir -p "$0/claude/projects" "$1" "$2" "$(dirname "$3")" && ln -sfn "$0/claude" /home/dev/.claude && : > "$3"', FAKE, s.cwd, s.state, s.transcript]);
      await h.exec(['tmux', 'new-session', '-d', '-s', s.name, '-x', '200', '-y', '50', '-c', s.cwd, '-e', `STUB_STATE=${s.state}`, 'claude', '--dangerously-skip-permissions']);
      const pid = Number((await h.exec(['tmux', 'display-message', '-p', '-t', s.name, '#{pane_pid}'])).trim());
      agents.push({ pid, cwd: s.cwd, kind: 'interactive', startedAt: Date.now(), sessionId: s.id, name: s.name, status: 'idle' });
    }
    await h.exec(['sh', '-c', 'printf %s "$1" > "$0"', `${FAKE}/agents.json`, JSON.stringify(agents)]);

    const runners = new Map<MachineId, CommandRunner>([[host, new WatchedSsh({ host, controlDir: path.join(root, 'ssh'), configFile: h.configFile })]]);
    fs.mkdirSync(path.join(root, 'ssh'), { mode: 0o700 });
    core = new Core({
      repo,
      settings: tempSettings(root),
      runners,
      sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: () => 'connected' }),
      detector: new AskDetector({ classify: null, minModelChars: 40, idGen: randomUUID }),
      classifier: { status: () => 'rules-only' },
      pollMs: 500,
      backoffMs: [1000, 2000],
      now: Date.now,
      projectsDir: path.join(root, 'projects'),
      attachmentsDir: path.join(root, 'attachments')
    });
    core.on('notify', (n) => notes.push(n));
    await core.start();
  }, 300_000);

  afterAll(async () => {
    await core?.stop();
    await h?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the machine stays connected for 30 s and all six threads update', async () => {
    // A retry is judged on its own run: its own lines (tagged), and only the stderr and notifies after the failure.
    const tag = randomUUID().slice(0, 8);
    onTestFailed(() => { stderrs.length = 0; notes.length = 0; });
    const ids = new Set(sessions.map((s) => s.id));
    await until(() => core.snapshot().sessions.filter((s) => ids.has(s.id) && s.status !== 'ended').length === N, 30_000);
    const states = new Set<string>();
    const sample = setInterval(() => states.add(core.snapshot().machines.find((m) => m.id === host)?.state ?? 'missing'), 100);
    try {
      for (let round = 0; round < 10; round++) {
        for (const s of sessions) await h.exec(['sh', '-c', 'printf %s "$1" >> "$0"', s.transcript, line(s, `${s.name} round ${round} ${tag}`)]);
        await new Promise((r) => setTimeout(r, 3000));
      }
      for (const s of sessions) {
        const texts = await until(() => {
          const t = repo.thread(s.id).filter((i) => i.kind === 'agent' && i.text.endsWith(tag)).map((i) => i.text);
          return t.length >= 10 && t;
        }, 10_000).catch(() => repo.thread(s.id).map((i) => i.text));
        expect(texts, s.name).toEqual(Array.from({ length: 10 }, (_, r) => `${s.name} round ${r} ${tag}`));
      }
    } finally {
      clearInterval(sample);
    }
    expect(stderrs.filter((e) => /refused|disabling multiplexing/.test(e)), 'channels refused by sshd').toEqual([]);
    expect([...states]).toEqual(['connected']);
    expect(notes.filter((n) => n.event === 'machine')).toEqual([]);
    expect(core.snapshot().sessions.filter((s) => ids.has(s.id) && s.status === 'ended')).toEqual([]);
  }, 120_000);

  test("claude missing from the remote's non-interactive PATH shows its error on the machine (final review Minor)", async () => {
    const problem = () => core.snapshot().machines.find((m) => m.id === host)?.problem;
    // bash sources ~/.bashrc for ssh commands, so a PATH set there is the one `claude agents` runs with.
    await h.exec(['sh', '-c', 'cp ~/.bashrc ~/.bashrc.orig && { echo "PATH=/usr/bin:/bin"; cat ~/.bashrc.orig; } > ~/.bashrc']);
    try {
      expect(await until(problem, 15_000)).toBe('sh: 1: claude: not found'); // the remote's sh is dash
      expect(core.snapshot().machines.find((m) => m.id === host)?.state).toBe('connected');
    } finally {
      await h.exec(['sh', '-c', 'mv ~/.bashrc.orig ~/.bashrc']);
    }
    await until(() => !problem(), 15_000);
  }, 60_000);
});
