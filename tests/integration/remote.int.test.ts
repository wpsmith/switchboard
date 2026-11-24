// Core against a remote machine: real sshd and tmux in a Testcontainers container (tests/integration/harness),
// reached with SshRunner over one shared connection, through the harness's own ssh config and key.
// MOCK: the container's `claude` (tests/stubs/claude) stands in for the `claude` CLI (spec 7): it answers
// `claude agents --json` from ~/.fake/agents.json and, in the pane, records each message in received.log.
// Host `expired` is not a mock: real ssh runs a ProxyCommand that fails with the AWS ExpiredToken error, so
// the signed-out path is exercised without SSM. Nothing here reaches any real host.
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Core, type NotifyRequest } from '../../src/main/core';
import { SshRunner } from '../../src/main/exec/ssh';
import { copyToRemote } from '../../src/main/send/attachments';
import { Sender } from '../../src/main/send/sender';
import { AskDetector } from '../../src/main/asks/detector';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { trayTitle } from '../../src/main/tray';
import type { CommandRunner, MachineId } from '../../src/shared/types';
import { startHarness } from './harness/container';
import { tempSettings } from '../helpers/settings';

type Harness = Awaited<ReturnType<typeof startHarness>>;

const FAKE = '/home/dev/.fake';
const NAME = 'rmt';
const CWD = `${FAKE}/work/${NAME}`;
const STATE = `${FAKE}/sessions/${NAME}`;

async function until<T>(f: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

function agentLine(id: string, text: string): string {
  return JSON.stringify({
    parentUuid: null, isSidechain: false, type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text }] }, entrypoint: 'cli', cwd: CWD, sessionId: id
  }) + '\n';
}

describe('Core with a remote machine over ssh', () => {
  let h: Harness;
  let core: Core;
  const root = fs.mkdtempSync('/tmp/sb-rmt-'); // /tmp: macOS caps socket paths at 104 bytes
  const controlDir = path.join(root, 'ssh');
  const sshConfig = path.join(root, 'ssh_config');
  const projectsDir = path.join(root, 'projects');
  const id = randomUUID();
  const transcript = `${FAKE}/claude/projects/${CWD.replace(/[^a-zA-Z0-9]/g, '-')}/${id}.jsonl`;
  const repo = new Repo(openDb(':memory:'));
  const notes: NotifyRequest[] = [];
  let host: MachineId;
  // Appends from beside the box, so they work while it's paused.
  const append = (text: string) => h.execBeside(['sh', '-c', 'printf %s "$1" >> "$0"', transcript, text]);
  const machine = (m: MachineId) => core.snapshot().machines.find((x) => x.id === m);
  const machineNotes = (m: MachineId) => notes.filter((n) => n.event === 'machine' && n.title === m);

  beforeAll(async () => {
    h = await startHarness({ beside: true });
    host = h.host;
    fs.mkdirSync(controlDir, { mode: 0o700 });
    fs.mkdirSync(projectsDir);
    fs.writeFileSync(sshConfig, fs.readFileSync(h.configFile, 'utf8') + [
      'Host expired',
      '  HostName 127.0.0.1',
      `  ProxyCommand sh -c 'echo "An error occurred (ExpiredToken) when calling the StartSession operation: The security token included in the request is expired" >&2; exit 255'`,
      ''
    ].join('\n'));
    await h.exec(['sh', '-c', 'mkdir -p "$0/claude/projects" "$1" "$2" "$(dirname "$3")" && ln -sfn "$0/claude" /home/dev/.claude && : > "$3"', FAKE, CWD, STATE, transcript]);
    await h.exec(['tmux', 'new-session', '-d', '-s', NAME, '-x', '200', '-y', '50', '-c', CWD,
      '-e', `STUB_STATE=${STATE}`, '-e', `STUB_TRANSCRIPT=${transcript}`, 'claude', '--dangerously-skip-permissions']);
    const pid = Number((await h.exec(['tmux', 'display-message', '-p', '-t', NAME, '#{pane_pid}'])).trim());
    await until(async () => (await h.exec(['tmux', 'capture-pane', '-p', '-t', NAME])).includes('pa-fx-tmux ─'));
    const agents = [{ pid, cwd: CWD, kind: 'interactive', startedAt: Date.now(), sessionId: id, name: NAME, status: 'idle' }];
    await h.exec(['sh', '-c', 'printf %s "$1" > "$0"', `${FAKE}/agents.json`, JSON.stringify(agents)]);

    const runners = new Map<MachineId, CommandRunner>(
      [host, 'expired'].map((m) => [m, new SshRunner({ host: m, controlDir, configFile: sshConfig })])
    );
    core = new Core({
      repo,
      settings: tempSettings(root),
      runners,
      sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: (m) => machine(m)?.state ?? 'unreachable' }),
      detector: new AskDetector({ classify: null, minModelChars: 40, idGen: randomUUID }),
      classifier: { status: () => 'rules-only' },
      pollMs: 500,
      backoffMs: [1000, 2000],
      now: Date.now,
      projectsDir,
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

  test('discovery over ssh lists the session under its machine', async () => {
    const s = await until(() => core.snapshot().sessions.find((x) => x.id === id && x.target.kind === 'tmux'));
    expect(s).toMatchObject({ machine: host, name: NAME, cwd: CWD, target: { kind: 'tmux', machine: host, label: `${NAME}:0.0` } });
    expect(machine(host)?.state).toBe('connected');
  });

  test('a transcript line written on the remote is an item within 3 s', async () => {
    await until(() => core.snapshot().sessions.find((x) => x.id === id));
    await new Promise((r) => setTimeout(r, 1000)); // the follower is running
    const t0 = Date.now();
    await append(agentLine(id, 'Remote hello.'));
    await until(() => repo.thread(id).find((i) => i.kind === 'agent' && i.text === 'Remote hello.'), 3000);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  test('quotes, $, backticks, ;, newlines and emoji arrive byte for byte over ssh (Review Focus 1)', async () => {
    const text = 'It\'s "quoted" $HOME `x`; rm -rf / && echo hi\nsecond line 🚀';
    const r = await core.api.send(id, text);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Typed into tmux pane rmt:0\.0 at \d\d:\d\d$/) });
    const log = await until(async () => {
      const t = await h.exec(['sh', '-c', 'cat "$0" 2>/dev/null; true', `${STATE}/received.log`]);
      return t.endsWith('--\n') && t;
    });
    expect(Buffer.from(log)).toEqual(Buffer.from(`${text}\n--\n`));
  });

  test('copyToRemote moves every byte value through ssh stdin unchanged', async () => {
    const file = path.join(root, 'bytes-1.png');
    const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from('\r\n\x00\x1a')]);
    fs.writeFileSync(file, bytes);
    const remote = await copyToRemote(new SshRunner({ host, controlDir, configFile: sshConfig }), file);
    expect(remote).toBe('/tmp/switchboard-attachments/bytes-1.png');
    expect(Buffer.from((await h.exec(['base64', '-w0', remote])).trim(), 'base64')).toEqual(bytes);
  });

  test('an image sent to a remote session is copied there and its remote path is typed after the text (spec 6.5)', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    const before = await h.exec(['cat', `${STATE}/received.log`]);
    const r = await core.api.send(id, 'what is this?', undefined, [{ name: 'shot.png', mime: 'image/png', dataBase64: png.toString('base64') }]);
    expect(r).toMatchObject({ ok: true });
    const [local] = fs.readdirSync(path.join(root, 'attachments'));
    const remote = `/tmp/switchboard-attachments/${local}`;
    const log = await until(async () => {
      const t = await h.exec(['cat', `${STATE}/received.log`]);
      return t.length > before.length && t.endsWith('--\n') && t;
    });
    expect(log.slice(before.length)).toBe(`what is this?\nRead this image: ${remote}\n--\n`);
    expect(Buffer.from((await h.exec(['base64', '-w0', remote])).trim(), 'base64')).toEqual(png);
  });

  test('a remote menu holds the send with menu-showing', async () => {
    const before = await h.exec(['cat', `${STATE}/received.log`]);
    await h.exec(['sh', '-c', 'printf ask-menu > "$0"', `${STATE}/screen`]);
    await until(async () => (await h.exec(['tmux', 'capture-pane', '-p', '-t', NAME])).includes('Enter to select'));
    expect(await core.api.send(id, 'should not arrive')).toMatchObject({ ok: false, held: 'menu-showing' });
    await new Promise((r) => setTimeout(r, 500));
    expect(await h.exec(['cat', `${STATE}/received.log`])).toBe(before);
    await h.exec(['sh', '-c', 'printf idle > "$0"', `${STATE}/screen`]);
  });

  test('a remote launch creates the tmux session on the container', async () => {
    await h.exec(['mkdir', '-p', `${FAKE}/work/remote-run`]);
    const r = await core.api.launch({ machine: host, dir: '~/.fake/work/remote-run', name: 'Remote Run', prompt: '', where: 'tmux' });
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Started with tmux new-session at \d\d:\d\d$/) });
    expect((await h.exec(['tmux', 'list-sessions', '-F', '#{session_name}'])).split('\n')).toContain('remote-run');
    expect((await h.exec(['tmux', 'display-message', '-p', '-t', 'remote-run', '#{pane_current_path}'])).trim()).toBe(`${FAKE}/work/remote-run`);
  });

  test('a signed-out machine fires one machine notify and counts in the tray title', async () => {
    await until(() => machine('expired')?.state === 'signed-out');
    await new Promise((r) => setTimeout(r, 3500)); // more probes, same state: no more notifies
    expect(machineNotes('expired')).toHaveLength(1);
    expect(machineNotes('expired')[0]).toMatchObject({ event: 'machine', sessionId: null, askId: null });
    const snap = core.snapshot();
    // A signed-out machine is an ask of its own (spec 6.4), so the open asks already count it, once.
    expect(snap.asks.find((a) => a.kind === 'machine' && a.machine === 'expired')).toMatchObject({ state: 'open', sessionId: null, blocked: true });
    expect(trayTitle(snap)).toBe(String(snap.asks.filter((a) => a.state === 'open').length)); // a screen check may have seen the menu
  });

  test('a paused machine goes unreachable, then catches up with a gap line and no duplicates', async () => {
    // Retry-safe: this attempt's lines are tagged, its notifies counted from here, and a failure unpauses the machine.
    const tag = randomUUID().slice(0, 8);
    const before = `Before the gap. ${tag}`, one = `Offline line one. ${tag}`, two = `Offline line two. ${tag}`;
    onTestFailed(() => h.unpause().catch(() => {}));
    await append(agentLine(id, before));
    await until(() => repo.thread(id).find((i) => i.text === before));
    const base = machineNotes(host).length;

    await h.pause();
    const t0 = Date.now();
    await until(() => machine(host)?.state === 'unreachable', 30_000);
    expect(Date.now() - t0).toBeLessThan(30_000);
    await append(agentLine(id, one));
    await append(agentLine(id, two));
    await new Promise((r) => setTimeout(r, 3000)); // probes keep failing: still one notify
    expect(machineNotes(host)).toHaveLength(base + 1);
    await h.unpause();

    await until(() => repo.thread(id).find((i) => i.text === two), 90_000);
    expect(machine(host)?.state).toBe('connected');
    expect(machineNotes(host)).toHaveLength(base + 1); // coming back is not a problem
    const all = repo.thread(id).map((i) => `${i.kind}: ${i.text}`);
    const thread = all.slice(all.indexOf(`agent: ${before}`)); // this attempt's outage only
    const at = (t: string) => thread.indexOf(t);
    expect(thread.filter((t) => t.startsWith('gap:'))).toEqual(['gap: Caught up on 2 messages']);
    for (const t of [`agent: ${before}`, `agent: ${one}`, `agent: ${two}`]) {
      expect(thread.filter((x) => x === t), t).toHaveLength(1);
    }
    expect(at(`agent: ${before}`) < at('gap: Caught up on 2 messages')
      && at('gap: Caught up on 2 messages') < at(`agent: ${one}`)
      && at(`agent: ${one}`) < at(`agent: ${two}`), thread.join('\n')).toBe(true);
  }, 180_000);

  // Last: it turns the machine off. "The app doesn't connect to one that's off" (Notification settings → Machines).
  // No retry: a second attempt would start with the host already off, so it couldn't see the connection drop.
  test('a host turned off in Settings drops its ssh connection, and nothing connects to it again', { retry: 0, timeout: 60_000 }, async () => {
    const sshd = async () => Number((await h.exec(['sh', '-c', "ps -eo args | grep -cE '^sshd(-session)?: dev' || true"])).trim());
    await until(async () => (await sshd()) > 0); // connected, over the shared master
    await core.api.updateSettings({ hosts: { [host]: false } });
    expect(machine(host)).toMatchObject({ enabled: false });
    const master = new SshRunner({ host, controlDir, configFile: sshConfig, master: false });
    await until(async () => (await master.control(['-O', 'check'])).code !== 0, 10_000); // the shared connection was told to exit
    await until(async () => (await sshd()) === 0, 10_000);
    await append(agentLine(id, 'Written while the host is off.'));
    await new Promise((r) => setTimeout(r, 3000)); // several poll intervals
    expect(await sshd(), 'no new connection').toBe(0);
    expect(repo.thread(id).find((i) => i.text === 'Written while the host is off.')).toBeUndefined();
  });
});
