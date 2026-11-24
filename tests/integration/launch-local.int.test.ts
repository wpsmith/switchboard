// Launcher against a real, private local tmux server (tmux -L switchboard-test-<rand> -f /dev/null).
// tmux is already on the Mac, so no container is needed. MOCK: tests/stubs/claude stands in for the
// `claude` CLI (spec 7); it appends its argv to $STUB_STATE/argv.log.
import { afterAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TMUX_DIR } from '../tmux-sweep';
import { LocalRunner } from '../../src/main/exec/runner';
import { finalSlug } from '../../src/main/exec/quote';
import { Launcher } from '../../src/main/launch/launcher';

const SOCK = `switchboard-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const PREFIX = ['-L', SOCK, '-f', '/dev/null'];
const STUBS = path.resolve(__dirname, '../stubs');
const tmux = (...args: string[]) => execFileSync('tmux', [...PREFIX, ...args], { encoding: 'utf8' });

async function until<T>(f: () => T | undefined, ms = 10_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('Launcher on a local tmux server', () => {
  const state = fs.mkdtempSync('/tmp/sb-launch-');
  const dir = fs.mkdtempSync('/tmp/sb-launch-dir-');
  const argvLog = path.join(state, 'argv.log');
  // The tmux server starts from this call, so the pane gets this env: the stub claude first on PATH.
  const env = { ...process.env, PATH: `${STUBS}:${process.env.PATH}`, STUB_STATE: state };
  const launcher = new Launcher(new Map([['local', new LocalRunner({ env, tmuxPrefix: PREFIX })]]), Date.now);

  afterAll(() => {
    try { tmux('kill-server'); } catch { /* already gone */ }
    fs.rmSync(path.join(TMUX_DIR, SOCK), { force: true });   // tmux leaves the socket behind
    fs.rmSync(state, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('starts claude in a session named after the slug, with the three flags and the first message', async () => {
    const name = 'Accept Run';
    const r = await launcher.launch({ machine: 'local', dir, name, prompt: 'hello', where: 'tmux' });
    expect(r).toMatchObject({ ok: true, receipt: expect.stringMatching(/^Started with tmux new-session at \d\d:\d\d$/) });
    expect(tmux('list-sessions', '-F', '#{session_name}').split('\n')).toContain(finalSlug(name));
    const line = await until(() => (fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').trimEnd().split('\n').at(-1) : undefined));
    expect(line).toBe('--dangerously-skip-permissions --verbose --chrome hello');
    expect(tmux('display-message', '-p', '-t', finalSlug(name), '#{pane_current_path}').trim()).toBe(fs.realpathSync(dir));
  });
});
