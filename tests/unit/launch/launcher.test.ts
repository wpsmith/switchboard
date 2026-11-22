// Launcher argv and results. MOCK: a recording CommandRunner stands in for tmux; the real tmux run is
// covered by tests/integration/launch-local.int.test.ts.
import { describe, expect, test } from 'vitest';
import os from 'node:os';
import { Launcher } from '../../../src/main/launch/launcher';
import type { CommandRunner, LaunchForm, RunResult } from '../../../src/shared/types';

const AT = new Date(2026, 10, 19, 9, 5).getTime();
const form: LaunchForm = { machine: 'local', dir: '~/Projects/x', name: 'My Fix Session!!', prompt: 'hello', where: 'tmux' };

function runner(result: RunResult = { code: 0, stdout: '', stderr: '' }) {
  const calls: string[][] = [];
  const r: CommandRunner = {
    machine: 'local',
    run: async (argv) => (calls.push(argv), result),
    stream: () => ({ stop() {}, done: Promise.resolve(result) })
  };
  return { r, calls };
}

describe('Launcher', () => {
  test('starts tmux with the final slug as the session name and gives a receipt', async () => {
    const { r, calls } = runner();
    const res = await new Launcher(new Map([['local', r]]), () => AT).launch(form);
    expect(res).toEqual({ ok: true, receipt: 'Started with tmux new-session at 09:05' });
    expect(calls).toEqual([[
      'tmux', 'new-session', '-d', '-s', 'my-fix-session', '-c', `${os.homedir()}/Projects/x`,
      'claude', '--dangerously-skip-permissions', '--verbose', '--chrome', 'hello'
    ]]);
  });

  test('a tmux failure is held with its message', async () => {
    const { r } = runner({ code: 1, stdout: '', stderr: 'duplicate session: my-fix-session\n' });
    expect(await new Launcher(new Map([['local', r]]), () => AT).launch(form)).toEqual({
      ok: false, held: 'error', detail: 'tmux new-session failed: duplicate session: my-fix-session'
    });
  });

  test('a machine with no connection is not started, and nothing runs', async () => {
    const { r, calls } = runner();
    const l = new Launcher(new Map([['local', r]]), () => AT);
    expect(await l.launch({ ...form, machine: 'cutlass' })).toMatchObject({ ok: false, held: 'error', detail: 'No connection to cutlass' });
    expect(calls).toEqual([]);
  });

  test('a remote launch runs on its own runner and leaves ~ for the remote shell', async () => {
    const local = runner();
    const remote = runner();
    const l = new Launcher(new Map([['local', local.r], ['cutlass', remote.r]]), () => AT);
    expect(await l.launch({ ...form, machine: 'cutlass' })).toMatchObject({ ok: true });
    expect(local.calls).toEqual([]);
    expect(remote.calls[0]).toEqual(['tmux', 'new-session', '-d', '-s', 'my-fix-session', '-c', '~/Projects/x', 'claude', '--dangerously-skip-permissions', '--verbose', '--chrome', 'hello']);
  });

  test('herdr: two-step launch - split pane then start agent', async () => {
    const runResults = [
      { code: 0, stdout: 'w7:p2\n', stderr: '' }, // pane split returns pane id
      { code: 0, stdout: '', stderr: '' }          // agent start
    ];
    let callIndex = 0;
    const calls: string[][] = [];
    const r: CommandRunner = {
      machine: 'local',
      run: async (argv) => {
        calls.push(argv);
        return runResults[callIndex++] ?? { code: 1, stdout: '', stderr: 'unexpected call' };
      },
      stream: () => ({ stop() {}, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) })
    };
    const res = await new Launcher(new Map([['local', r]]), () => AT).launch({ ...form, where: 'herdr' });
    expect(res).toEqual({ ok: true, receipt: 'Started with herdr at 09:05' });
    expect(calls).toEqual([
      ['herdr', 'pane', 'split', '--direction', 'right', '--cwd', `${os.homedir()}/Projects/x`],
      ['herdr', 'agent', 'start', 'my-fix-session', '--kind', 'claude', '--pane', 'w7:p2', '--', '--dangerously-skip-permissions', '--verbose', '--chrome', 'hello']
    ]);
  });

  test('herdr without prompt: omits prompt from agent start', async () => {
    const runResults = [
      { code: 0, stdout: 'w7:p2\n', stderr: '' },
      { code: 0, stdout: '', stderr: '' }
    ];
    let callIndex = 0;
    const calls: string[][] = [];
    const r: CommandRunner = {
      machine: 'local',
      run: async (argv) => {
        calls.push(argv);
        return runResults[callIndex++] ?? { code: 1, stdout: '', stderr: 'unexpected call' };
      },
      stream: () => ({ stop() {}, done: Promise.resolve({ code: 0, stdout: '', stderr: '' }) })
    };
    const res = await new Launcher(new Map([['local', r]]), () => AT).launch({ ...form, where: 'herdr', prompt: '' });
    expect(res).toEqual({ ok: true, receipt: 'Started with herdr at 09:05' });
    expect(calls[1]).toEqual(['herdr', 'agent', 'start', 'my-fix-session', '--kind', 'claude', '--pane', 'w7:p2', '--', '--dangerously-skip-permissions', '--verbose', '--chrome']);
  });

  test('herdr pane split failure is held', async () => {
    const { r } = runner({ code: 1, stdout: '', stderr: 'no workspace open\n' });
    const res = await new Launcher(new Map([['local', r]]), () => AT).launch({ ...form, where: 'herdr' });
    expect(res).toEqual({ ok: false, held: 'error', detail: 'herdr pane split failed: no workspace open' });
  });
});

describe('Launcher with a chosen settings file', () => {
  const file = '/Volumes/My Disk/.claude/settings.bedrock.json';

  test('tmux: --settings and the path go to claude as two argv items', async () => {
    const { r, calls } = runner();
    await new Launcher(new Map([['local', r]]), () => AT).launch({ ...form, settingsFile: file });
    expect(calls[0].slice(7)).toEqual(['claude', '--dangerously-skip-permissions', '--verbose', '--chrome', '--settings', file, 'hello']);
  });

  test('herdr: after --, before the first message', async () => {
    const { r, calls } = runner({ code: 0, stdout: 'w7:p2\n', stderr: '' });
    await new Launcher(new Map([['local', r]]), () => AT).launch({ ...form, where: 'herdr', settingsFile: file });
    expect(calls[1]).toEqual(['herdr', 'agent', 'start', 'my-fix-session', '--kind', 'claude', '--pane', 'w7:p2', '--', '--dangerously-skip-permissions', '--verbose', '--chrome', '--settings', file, 'hello']);
  });
});
