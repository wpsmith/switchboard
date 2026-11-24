// Sender against a real, private local tmux server (tmux -L switchboard-test-<rand> -f /dev/null).
// tmux is already on the Mac, so no container is needed. MOCK: tests/stubs/claude stands in for the
// `claude` CLI in the pane (spec 7); it records each submitted message in $STUB_STATE/received.log.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TMUX_DIR } from '../tmux-sweep';
import { LocalRunner } from '../../src/main/exec/runner';
import { Sender } from '../../src/main/send/sender';
import type { Session } from '../../src/shared/types';

const SOCK = `switchboard-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const STUB = path.resolve(__dirname, '../stubs/claude');
const tmux = (...args: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...args], { encoding: 'utf8' });

async function until<T>(f: () => T | undefined, ms = 10_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('Sender into a local tmux pane', () => {
  const state = fs.mkdtempSync('/tmp/sb-send-');
  const received = path.join(state, 'received.log');
  const sender = new Sender({ runnerFor: () => new LocalRunner(), machineState: () => 'connected', tmuxPrefix: ['-L', SOCK] });
  let session: Session;

  beforeAll(async () => {
    tmux('new-session', '-d', '-s', 'sb', '-x', '250', '-y', '50', `STUB_STATE='${state}' exec '${STUB}'`);
    const [pane, pid, label] = tmux('display-message', '-p', '-t', 'sb', '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index}').trim().split(' ');
    session = {
      id: 'sess-int', machine: 'local', name: 'sb', cwd: state, transcriptPath: '', pid: Number(pid), status: 'idle',
      target: { kind: 'tmux', machine: 'local', pane, label }, muted: false, lastActivity: 0
    };
    await until(() => tmux('capture-pane', '-p', '-t', pane).includes('pa-fx-tmux ─'));
  });

  afterAll(() => {
    try { tmux('kill-server'); } catch { /* already gone */ }
    fs.rmSync(path.join(TMUX_DIR, SOCK), { force: true });   // tmux leaves the socket behind
    fs.rmSync(state, { recursive: true, force: true });
  });

  test('quotes, $, backticks, ;, newlines and emoji arrive byte for byte as one message (Review Focus 1)', async () => {
    const text = 'It\'s "quoted" $HOME `x`; rm -rf / && echo hi\nsecond line 🚀';
    const r = await sender.send(session, text);
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Typed into tmux pane sb:0\.0 at \d\d:\d\d$/) });
    const log = await until(() => (fs.existsSync(received) && fs.readFileSync(received, 'utf8').endsWith('--\n') ? fs.readFileSync(received, 'utf8') : undefined));
    expect(Buffer.from(log)).toEqual(Buffer.from(`${text}\n--\n`));
  });

  test('a menu on screen holds the message and nothing reaches the pane', async () => {
    const before = fs.readFileSync(received, 'utf8');
    fs.writeFileSync(path.join(state, 'screen'), 'ask-menu');
    await until(() => tmux('capture-pane', '-p', '-t', session.target.kind === 'tmux' ? session.target.pane : '').includes('Enter to select'));
    expect(await sender.send(session, 'should not arrive')).toMatchObject({ ok: false, held: 'menu-showing' });
    await new Promise((r) => setTimeout(r, 500));
    expect(fs.readFileSync(received, 'utf8')).toBe(before);
    fs.writeFileSync(path.join(state, 'screen'), 'idle');
  });

  test('a pane whose process is not the session\'s is never typed into (Review Focus 3)', async () => {
    const before = fs.readFileSync(received, 'utf8');
    await until(() => tmux('capture-pane', '-p', '-t', 'sb').includes('pa-fx-tmux ─'));
    expect(await sender.send({ ...session, pid: 1 }, 'wrong pane')).toMatchObject({ ok: false, held: 'wrong-process' });
    await new Promise((r) => setTimeout(r, 500));
    expect(fs.readFileSync(received, 'utf8')).toBe(before);
  });
});
