// Self-test of the acceptance harness (tests/acceptance/harness.ts) and the stub claude.
// MOCK: tests/stubs/claude stands in for Claude Code (spec 7). tmux is real, on a private server.
// This must pass before the stage suites can fail for the right reason. Run: npm run test:accept -- --grep harness
import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { launchAccept, type Accept } from './harness';

const run = promisify(execFile);
let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

test.describe('harness', () => {
  test('addSession makes a tmux pane on the private server running the stub', async () => {
    const s = await acc.addSession('selftest');
    expect(await s.received()).toEqual([]);

    // The pane runs the stub directly, so its pid is the one `claude agents --json` reports.
    const panes = await acc.tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}:#{window_index}.#{pane_index}');
    expect(panes).toContain(` ${s.pid} selftest:0.0`);
    const { stdout } = await run('claude', ['agents', '--json'], { env: { ...process.env, PATH: `${path.resolve('tests/stubs')}:${process.env.PATH}`, STUB_STATE: acc.stubState } });
    expect(JSON.parse(stdout)).toEqual([expect.objectContaining({ pid: s.pid, sessionId: s.id, name: 'selftest', status: 'busy',
      cwd: path.join(acc.root, 'work/selftest') })]);

    // The idle screen shows Claude's input box: ❯ followed by a no-break space (findings §2).
    await expect.poll(() => acc.tmux('capture-pane', '-p', '-t', 'selftest')).toContain('❯ ');
    await s.setScreen('ask-menu');
    await expect.poll(() => acc.tmux('capture-pane', '-p', '-t', 'selftest')).toContain('Enter to select · ↑/↓ to navigate · Esc to cancel');
  });

  test('a bracketed paste plus Enter arrives as one message, byte for byte', async () => {
    const s = await acc.addSession('paste');
    const text = 'It\'s "quoted" $HOME `x`; rm -rf / && echo hi\nsecond line 🚀';
    // The sender's steps (spec 6.5), with set-buffer in place of load-buffer's stdin: a bracketed paste, then Enter.
    await acc.tmux('set-buffer', '-b', 'accept', text);
    await acc.tmux('paste-buffer', '-p', '-d', '-b', 'accept', '-t', 'paste');
    await acc.tmux('send-keys', '-t', 'paste', 'Enter');
    await acc.tmux('send-keys', '-t', 'paste', '-l', 'use 2525');
    await acc.tmux('send-keys', '-t', 'paste', 'Enter');
    await expect.poll(() => s.received()).toEqual([text, 'use 2525']);

    // Each message also becomes a typed user line in the transcript, next to the harness's own lines.
    await s.say('Pass 3 is done.');
    await s.typeInTerminal('thanks');
    const file = fs.readdirSync(path.join(acc.root, 'projects'), { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${s.id}.jsonl`))!;
    const lines = fs.readFileSync(path.join(acc.root, 'projects', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.type, l.message.content])).toEqual([
      ['user', text], ['user', 'use 2525'], ['assistant', [{ type: 'text', text: 'Pass 3 is done.' }]], ['user', 'thanks']]);
    for (const l of lines) expect(l).toMatchObject({ sessionId: s.id, cwd: path.join(acc.root, 'work/paste'), entrypoint: 'cli' });
  });

  test('a session outside tmux, window, panels, tray and restart all work', async () => {
    const s = await acc.addSession('loose', { inTmux: false });
    expect(() => process.kill(s.pid, 0)).not.toThrow();
    expect(await acc.tmux('list-panes', '-a', '-F', '#{pane_pid}').catch(() => '')).not.toContain(String(s.pid));   // errors when no pane exists
    expect(await acc.window.title()).toBe('Switchboard');
    expect(await acc.panels()).toEqual([]);
    expect(typeof (await acc.trayTitle())).toBe('string');
    await acc.restart();
    expect(await acc.window.title()).toBe('Switchboard');
  });
});

