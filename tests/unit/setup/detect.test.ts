// Finding a tool on PATH and reading its version (setup spec 3.2). MOCK: a fake runner answers the version and gh
// calls; the PATH is temp folders holding stand-in files, so nothing on this Mac's PATH is looked at.
import { afterAll, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_MISSING, detect, ghAuth, HERDR_TOO_OLD, tooOld, which } from '../../../src/main/setup/detect';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-detect-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
function dir(name: string): string {
  fs.mkdirSync(path.join(tmp, name));
  return path.join(tmp, name);
}
const file = (d: string, name: string, mode = 0o755) => fs.writeFileSync(path.join(d, name), '#!/bin/sh\n', { mode });

const a = dir('a'), b = dir('b'), c = dir('c');
file(a, 'gh', 0o644); // not executable: skipped
fs.mkdirSync(path.join(b, 'tmux')); // a folder: skipped
file(b, 'gh');
file(c, 'gh');
file(c, 'tmux');
const PATH = ['', a, b, c].join(':');

function runner(answers: Record<string, Partial<RunResult>>, calls: string[][] = []): CommandRunner {
  return {
    machine: 'local',
    run: async (argv) => {
      calls.push(argv);
      return { code: 0, stdout: '', stderr: '', ...answers[argv.join(' ')] } as RunResult;
    },
    stream: () => { throw new Error('not used'); }
  };
}

describe('which', () => {
  test('the first executable file on PATH, skipping folders, files that don\'t run, and empty entries', () => {
    expect(which('gh', PATH)).toBe(path.join(b, 'gh'));
    expect(which('tmux', PATH)).toBe(path.join(c, 'tmux'));
    expect(which('herdr', PATH)).toBeNull();
  });
});

describe('detect', () => {
  test('runs the copy it found with the tool\'s version flag, with a 5 s limit', async () => {
    const calls: string[][] = [];
    const seen: (number | undefined)[] = [];
    const r = runner({ [`${path.join(c, 'tmux')} -V`]: { stdout: 'tmux 3.5a\n' } }, calls);
    const run = r.run;
    r.run = (argv, o) => (seen.push(o?.timeoutMs), run(argv, o));
    expect(await detect(r, 'tmux', PATH)).toEqual({ path: path.join(c, 'tmux'), version: '3.5a' });
    expect(calls).toEqual([[path.join(c, 'tmux'), '-V']]);
    expect(seen).toEqual([5_000]);
  });

  test('gh --version', async () => {
    expect(await detect(runner({ [`${path.join(b, 'gh')} --version`]: { stdout: 'gh version 2.96.0 (2026-07-02)\n' } }), 'gh', PATH)).toEqual({ path: path.join(b, 'gh'), version: '2.96.0' });
  });

  test('not on PATH: null, and nothing runs', async () => {
    const calls: string[][] = [];
    expect(await detect(runner({}, calls), 'herdr', PATH)).toBeNull();
    expect(calls).toEqual([]);
  });

  test('found, but its version can\'t be read: found with a null version', async () => {
    expect(await detect(runner({ [`${path.join(b, 'gh')} --version`]: { code: 1, stderr: 'boom' } }), 'gh', PATH)).toEqual({ path: path.join(b, 'gh'), version: null });
  });
});

describe('herdr too old', () => {
  test('below 0.9.1 only', () => {
    expect(tooOld('herdr', '0.9.0')).toBe(true);
    expect(tooOld('herdr', '0.8.12')).toBe(true);
    expect(tooOld('herdr', '0.9.1')).toBe(false);
    expect(tooOld('herdr', '0.9.5')).toBe(false);
    expect(tooOld('tmux', '0.1')).toBe(false);
    expect(HERDR_TOO_OLD).toBe('Switchboard needs herdr 0.9.1 or newer.');
  });
});

describe('ghAuth', () => {
  const STATUS = 'gh auth status --hostname github.com';
  const API = 'gh api repos/owner/switchboard --silent';

  test('signed in with access: done', async () => {
    const calls: string[][] = [];
    expect(await ghAuth(runner({}, calls), 'owner/switchboard')).toEqual({ state: 'done' });
    expect(calls).toEqual([STATUS.split(' '), API.split(' ')]);
  });

  test('signed out: missing, with Sign in; the repo isn\'t asked about', async () => {
    const calls: string[][] = [];
    expect(await ghAuth(runner({ [STATUS]: { code: 1 } }, calls), 'owner/switchboard')).toEqual({ state: 'missing', action: 'login' });
    expect(calls).toHaveLength(1);
  });

  test('signed in without access to the repo: you, with what to do', async () => {
    expect(await ghAuth(runner({ [API]: { code: 1 } }), 'owner/switchboard')).toEqual({
      state: 'you',
      note: "Signed in, but this account can't see the Switchboard repo. Ask the owner to add you."
    });
  });

  test('no slug (a dev run): only the sign-in is checked', async () => {
    const calls: string[][] = [];
    expect(await ghAuth(runner({}, calls), null)).toEqual({ state: 'done' });
    expect(calls).toEqual([STATUS.split(' ')]);
  });

  test('a given gh path runs instead of gh', async () => {
    const calls: string[][] = [];
    await ghAuth(runner({}, calls), null, '/x/bin/gh');
    expect(calls[0][0]).toBe('/x/bin/gh');
  });
});

test('Claude Code missing: Re-check, the note and the install page; no install', () => {
  expect(CLAUDE_MISSING).toEqual({
    state: 'missing',
    action: 'recheck',
    note: 'Not found on this Mac. Install it from Anthropic, then Re-check.',
    details: [['Install page', 'https://code.claude.com/docs/en/setup']]
  });
});
