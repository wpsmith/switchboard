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

  test('herdr and other machines are not started yet, and nothing runs', async () => {
    const { r, calls } = runner();
    const l = new Launcher(new Map([['local', r]]), () => AT);
    expect(await l.launch({ ...form, where: 'herdr' })).toMatchObject({ ok: false, held: 'error' });
    expect(await l.launch({ ...form, machine: 'cutlass' })).toMatchObject({ ok: false, held: 'error' });
    expect(calls).toEqual([]);
  });
});
