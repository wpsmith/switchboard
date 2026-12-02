// The code-signature check's commands and the tar-listing check (setup spec 3.6). MOCK: a fake runner answers
// codesign, spctl and tar, so these run anywhere; the real codesign, tar and ditto are in
// tests/integration/setup-install.int.test.ts.
import { describe, expect, test } from 'vitest';
import { extractTar, safeNames, verifyCode } from '../../../src/main/setup/verify';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

function runner(answer: (argv: string[]) => Partial<RunResult>, calls: string[][] = []): CommandRunner {
  return {
    machine: 'local',
    run: async (argv) => {
      calls.push(argv);
      return { code: 0, stdout: '', stderr: '', ...answer(argv) } as RunResult;
    },
    stream: () => { throw new Error('not used'); }
  };
}
const NOTARIZED = { stderr: 'x: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: X (VEKTX9H2N7)\n' };
const REQ = (team: string) => `-R=anchor apple generic and certificate leaf[subject.OU] = "${team}"`;

describe('verifyCode', () => {
  test('a command: codesign with the Team ID requirement, then spctl on its signature as a file', async () => {
    const calls: string[][] = [];
    await verifyCode(runner((a) => (a[0] === 'spctl' ? NOTARIZED : {}), calls), 'gh', '/s/gh', { teamId: 'VEKTX9H2N7', notarized: true });
    expect(calls).toEqual([
      ['codesign', '--verify', '--strict', REQ('VEKTX9H2N7'), '/s/gh'],
      ['spctl', '-a', '-t', 'open', '--context', 'context:primary-signature', '-vv', '/s/gh']
    ]);
  });

  test('an app: --deep, and spctl assesses it as an app', async () => {
    const calls: string[][] = [];
    await verifyCode(runner((a) => (a[0] === 'spctl' ? NOTARIZED : {}), calls), 'Ollama', '/s/Ollama.app', { teamId: '3MU9H2V9Y9', notarized: true, deep: true });
    expect(calls).toEqual([
      ['codesign', '--verify', '--strict', '--deep', REQ('3MU9H2V9Y9'), '/s/Ollama.app'],
      ['spctl', '-a', '-t', 'exec', '-vv', '/s/Ollama.app']
    ]);
  });

  test('a failed codesign: its first line, and spctl isn\'t run', async () => {
    const calls: string[][] = [];
    const r = runner(() => ({ code: 3, stderr: 'test-requirement: code failed to satisfy specified code requirement(s)\nmore\n' }), calls);
    await expect(verifyCode(r, 'gh', '/s/gh', { teamId: 'VEKTX9H2N7', notarized: true })).rejects.toThrow(
      "gh's code signature didn't check out: test-requirement: code failed to satisfy specified code requirement(s)"
    );
    expect(calls).toHaveLength(1);
  });

  test('spctl must say notarized, even when it exits 0', async () => {
    const r = runner((a) => (a[0] === 'spctl' ? { stderr: '/s/gh: accepted\nsource=Developer ID\n' } : {}));
    await expect(verifyCode(r, 'gh', '/s/gh', { teamId: 'VEKTX9H2N7', notarized: true })).rejects.toThrow("gh's code signature didn't check out: /s/gh: accepted");
    const rejected = runner((a) => (a[0] === 'spctl' ? { code: 3, stderr: '/s/gh: rejected\nsource=Notarized Developer ID\n' } : {}));
    await expect(verifyCode(rejected, 'gh', '/s/gh', { teamId: 'VEKTX9H2N7', notarized: true })).rejects.toThrow('rejected');
  });
});

describe('safeNames', () => {
  test('relative names inside the folder only', () => {
    expect(safeNames(['tmux'])).toBe(true);
    expect(safeNames(['./tmux', 'a/b/', 'a/b/c..d'])).toBe(true);
    expect(safeNames(['/etc/passwd'])).toBe(false);
    expect(safeNames(['../tmux'])).toBe(false);
    expect(safeNames(['a/../../tmux'])).toBe(false);
    expect(safeNames(['a/..'])).toBe(false);
    expect(safeNames([])).toBe(false);
  });
});

test('extractTar lists first and never extracts an unsafe archive', async () => {
  const calls: string[][] = [];
  const r = runner((a) => (a[1] === '-tzf' ? { stdout: 'tmux\n../evil\n' } : {}), calls);
  await expect(extractTar(r, '/s/t.tgz', '/s/out')).rejects.toThrow('outside');
  expect(calls).toEqual([['tar', '-tzf', '/s/t.tgz']]);
});
