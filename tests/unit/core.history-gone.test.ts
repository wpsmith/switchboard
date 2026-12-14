// historyGone: main notices a deleted transcript (Task T2.0, spec 5.4).
// No Testcontainers: a temporary ~/.claude folder (the real fs) and the core.machines.test.ts fakeRunner (MOCK) for the remote.
import { afterEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Core } from '../../src/main/core';
import { Repo } from '../../src/main/store/repo';
import { openDb } from '../../src/main/store/db';
import { AskDetector } from '../../src/main/asks/detector';
import { Sender } from '../../src/main/send/sender';
import type { CommandRunner, MachineId, RunResult, Session } from '../../src/shared/types';
import { tempSettings } from '../helpers/settings';
import { checkHistory, historyGoneNow } from '../../src/main/sessions/history';

// Module-level stat control for two-run difference test
let testStatImpl: ((p: string) => Promise<any>) | null = null;

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    stat: async (p: string) => {
      if (testStatImpl) return testStatImpl(p);
      return actual.stat(p);
    }
  };
});

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' });

async function until<T>(f: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface Fake extends CommandRunner {
  calls: string[][];
  listed: RunResult;
}

function fakeRunner(machine: MachineId): Fake {
  const r: Fake = {
    machine,
    calls: [],
    listed: ok(),
    async run(argv) {
      r.calls.push(argv);
      return r.listed;
    },
    stream() {
      throw new Error('not used');
    }
  };
  return r;
}

let core: Core | null = null;
let tmp = '';
let usingFakeTimers = false;

afterEach(async () => {
  if (usingFakeTimers) {
    vi.useRealTimers();
    usingFakeTimers = false;
  }
  await core?.stop();
  core = null;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function world(opts?: { pollMs?: number } & Partial<ConstructorParameters<typeof Core>[0]>) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-history-'));
  const local = fakeRunner('local');
  const repo = new Repo(openDb(':memory:'));
  const settings = tempSettings(tmp);
  const runners = new Map<MachineId, CommandRunner>([['local', local]]);
  const { pollMs = 25, ...deps } = opts ?? {};
  core = new Core({
    repo,
    settings,
    runners,
    sender: new Sender({ runnerFor: (m) => runners.get(m)!, machineState: () => 'connected' }),
    detector: new AskDetector({ classify: null, minModelChars: 40, idGen: () => 'x' }),
    classifier: { status: () => 'rules-only' },
    pollMs,
    backoffMs: [60_000],
    now: Date.now,
    projectsDir: tmp,
    pageTitle: async () => null,
    ...deps
  });
  return { core, local, repo };
}

describe('historyGone: checkHistory', () => {
  test('deleting an ended session\'s transcript sets historyGone on the next retention pass', async () => {
    const { core, repo } = world();
    const projectDir = path.join(tmp, 'demo');
    fs.mkdirSync(projectDir, { recursive: true });
    const transcript = path.join(projectDir, 'transcript.jsonl');
    fs.writeFileSync(transcript, '{}');
    repo.upsertSession({
      id: 'sess-1',
      machine: 'local',
      status: 'idle',
      name: 'old-session',
      transcriptPath: transcript,
      cwd: projectDir,
      lastActivity: Date.now() - 10_000,
      pid: null,
      target: { kind: 'none' },
      muted: false
    });
    await core.start();
    // Transcript exists: no historyGone
    expect(core.snapshot().sessions.find((s) => s.id === 'sess-1')?.historyGone).toBeUndefined();
    // Delete transcript
    fs.unlinkSync(transcript);
    // Run retention pass
    const sessions = core.snapshot().sessions;
    const now = Date.now();
    const result = await checkHistory(sessions, {
      live: (s: Session) => false,
      machineOnline: () => true,
      runner: () => undefined,
      stat: async (p: string) => fs.promises.stat(p),
      now,
      known: new Map()
    });
    expect(result.get('sess-1')).toBe(now);
  });

  test('launch: an ended session whose transcript is already gone carries historyGone after start, with no timer', async () => {
    const { core, repo } = world();
    repo.upsertSession({
      id: 'gone-1',
      machine: 'local',
      status: 'idle',
      name: 'old-session',
      transcriptPath: path.join(tmp, 'nowhere', 'transcript.jsonl'),
      cwd: tmp,
      lastActivity: Date.now() - 10_000,
      pid: null,
      target: { kind: 'none' },
      muted: false
    });
    await core.start();
    await until(() => core.snapshot().sessions.find((s) => s.id === 'gone-1')?.historyGone);
  });

  test('EACCES leaves it unset, and so does an empty transcriptPath', async () => {
    const sessions: Session[] = [
      {
        id: 'sess-1',
        machine: 'local',
        status: 'idle',
        name: 'eacces',
        transcriptPath: '/denied',
        projectDir: '/denied',
        lastActivity: Date.now(),
        cwd: '/denied'
      },
      {
        id: 'sess-2',
        machine: 'local',
        status: 'idle',
        name: 'empty-path',
        transcriptPath: '',
        projectDir: '/empty',
        lastActivity: Date.now(),
        cwd: '/empty'
      }
    ];
    const now = Date.now();
    const result = await checkHistory(sessions, {
      live: () => false,
      machineOnline: () => true,
      runner: () => undefined,
      stat: async (p: string) => {
        const e: any = new Error('EACCES');
        e.code = 'EACCES';
        throw e;
      },
      now,
      known: new Map()
    });
    expect(result.get('sess-1')).toBeUndefined();
    expect(result.get('sess-2')).toBeUndefined();
  });

  test('a live session is not checked', async () => {
    const sessions: Session[] = [{
      id: 'live',
      machine: 'local',
      status: 'busy',
      name: 'live',
      transcriptPath: '/live/t.jsonl',
      projectDir: '/live',
      lastActivity: Date.now(),
      cwd: '/live'
    }];
    let statCalled = false;
    await checkHistory(sessions, {
      live: (s) => s.id === 'live',
      machineOnline: () => true,
      runner: () => undefined,
      stat: async () => {
        statCalled = true;
        throw new Error('should not be called');
      },
      now: Date.now(),
      known: new Map()
    });
    expect(statCalled).toBe(false);
  });

  test('a transcript put back clears it', async () => {
    const sessions: Session[] = [{
      id: 'sess-1',
      machine: 'local',
      status: 'idle',
      name: 'restored',
      transcriptPath: path.join(tmp, 'restored.jsonl'),
      projectDir: tmp,
      lastActivity: Date.now(),
      cwd: tmp,
      historyGone: Date.now() - 5000
    }];
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'restored.jsonl'), '{}');
    const result = await checkHistory(sessions, {
      live: () => false,
      machineOnline: () => true,
      runner: () => undefined,
      stat: async (p: string) => fs.promises.stat(p),
      now: Date.now(),
      known: new Map([['sess-1', Date.now() - 5000]])
    });
    expect(result.get('sess-1')).toBeUndefined();
  });

  test('remote: one batched test -e per connected machine, paths as arguments; an offline machine leaves it unknown', async () => {
    const devboxRunner = fakeRunner('devbox');
    const sessions: Session[] = [
      {
        id: 'remote-1',
        machine: 'devbox',
        status: 'idle',
        name: 'remote-1',
        transcriptPath: '/home/user/.claude/t1.jsonl',
        projectDir: '/home/user/p1',
        lastActivity: Date.now(),
        cwd: '/home/user/p1'
      },
      {
        id: 'remote-2',
        machine: 'devbox',
        status: 'idle',
        name: 'remote-2',
        transcriptPath: '/home/user/.claude/t2.jsonl',
        projectDir: '/home/user/p2',
        lastActivity: Date.now(),
        cwd: '/home/user/p2'
      },
      {
        id: 'gpu-box-sess',
        machine: 'gpu-box',
        status: 'idle',
        name: 'offline-sess',
        transcriptPath: '/home/gpu/.claude/t.jsonl',
        projectDir: '/home/gpu/p',
        lastActivity: Date.now(),
        cwd: '/home/gpu/p'
      }
    ];
    // devboxRunner returns paths that don't exist (were printed by the script)
    devboxRunner.listed = ok('/home/user/.claude/t1.jsonl\n');
    await checkHistory(sessions, {
      live: () => false,
      machineOnline: (m) => m === 'devbox',
      runner: (m) => m === 'devbox' ? devboxRunner : undefined,
      stat: async () => { throw new Error('stat should not be called for remote'); },
      now: Date.now(),
      known: new Map()
    });
    // Exactly one batched call to devbox
    expect(devboxRunner.calls.length).toBe(1);
    const [call] = devboxRunner.calls;
    expect(call.slice(0, 3)).toEqual(['sh', '-c', 'for p; do test -e "$p" || printf "%s\\n" "$p"; done']);
    expect(call[3]).toBe('sh');
    expect(call.slice(4).sort()).toEqual(['/home/user/.claude/t1.jsonl', '/home/user/.claude/t2.jsonl']);
    // No call for offline gpu-box
  });

  test('a follower\'s watch error with ENOENT sets it at once', async () => {
    const transcript = path.join(tmp, 'gone.jsonl');
    const result = await historyGoneNow(transcript, async (p: string) => fs.promises.stat(p));
    expect(result).toBe(true);
  });

  // 15s timeout: this case advances two simulated days of fake-timer polling with real async fs twice over,
  // which is heavy wall-clock work and marginal against vitest's 5s default on a loaded machine. It asserts a
  // logic property (the changed()-call difference is exactly 1), not timing, so the headroom doesn't weaken it.
  test('two retention passes: difference proves the guard works', async () => {
    const DAY_MS = 86_400_000;

    const runTest = async (deleteAfterFirstCheck: boolean): Promise<number> => {
      const statCalls = new Map<string, number>();
      const { stat: realStat } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

      // Control what stat returns
      testStatImpl = async (p: string) => {
        const count = statCalls.get(p) || 0;
        statCalls.set(p, count + 1);

        // After the launch check and the first daily pass, return ENOENT for transcript if deleteAfterFirstCheck
        if (deleteAfterFirstCheck && p.includes('transcript.jsonl') && count > 1) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }

        return realStat(p);
      };

      // Build world
      const { core: c, repo } = world({ pollMs: 60_000, screenMs: 60_000 });
      const projectDir = path.join(tmp, `run-${deleteAfterFirstCheck ? 'B' : 'A'}`);
      fs.mkdirSync(projectDir, { recursive: true });
      const transcript = path.join(projectDir, 'transcript.jsonl');
      fs.writeFileSync(transcript, '{}');
      repo.upsertSession({
        id: 'sess-1',
        machine: 'local',
        status: 'ended',
        name: 'old-session',
        transcriptPath: transcript,
        cwd: projectDir,
        lastActivity: Date.now() - 10_000,
        pid: null,
        target: { kind: 'none' },
        muted: false
      });

      // Count changed() calls
      let changedCalls = 0;
      const coreAny = c as any;
      const originalChanged = coreAny.changed.bind(c);
      coreAny.changed = function(this: any) {
        changedCalls++;
        return originalChanged.call(this);
      };

      vi.useFakeTimers();
      usingFakeTimers = true;
      await c.start();
      await Promise.resolve();

      // First retention pass: advance by DAY_MS
      await vi.advanceTimersByTimeAsync(DAY_MS);
      await Promise.resolve();

      // Reset counter after first retention pass
      changedCalls = 0;

      // Second retention pass: advance by another DAY_MS
      await vi.advanceTimersByTimeAsync(DAY_MS);
      await Promise.resolve();

      await c.stop();
      vi.useRealTimers();
      usingFakeTimers = false;
      testStatImpl = null;

      return changedCalls;
    };

    const nA = await runTest(false);
    const nB = await runTest(true);

    // With the guard: A has only other timers' calls, B has those plus one for historyGone change
    expect(nB - nA).toBe(1);
  }, 15_000);

  test('450 paths are chunked into 3 calls of 200, 200, 50', async () => {
    const devboxRunner = fakeRunner('devbox');
    const sessions: Session[] = [];
    const allPaths: string[] = [];
    // Create 450 fake sessions
    for (let i = 0; i < 450; i++) {
      const p = `/home/user/.claude/t${i}.jsonl`;
      allPaths.push(p);
      sessions.push({
        id: `remote-${i}`,
        machine: 'devbox',
        status: 'idle',
        name: `remote-${i}`,
        transcriptPath: p,
        projectDir: '/home/user/p',
        lastActivity: Date.now(),
        cwd: '/home/user/p'
      });
    }
    // Runner returns a subset as missing
    devboxRunner.listed = ok(allPaths.slice(0, 10).join('\n') + '\n');
    await checkHistory(sessions, {
      live: () => false,
      machineOnline: (m) => m === 'devbox',
      runner: (m) => m === 'devbox' ? devboxRunner : undefined,
      stat: async () => { throw new Error('stat should not be called for remote'); },
      now: Date.now(),
      known: new Map()
    });
    // Exactly 3 calls: 200, 200, 50
    expect(devboxRunner.calls.length).toBe(3);
    // First call has 200 paths
    expect(devboxRunner.calls[0].length).toBe(200 + 4); // 4 = ['sh', '-c', script, 'sh']
    // Second call has 200 paths
    expect(devboxRunner.calls[1].length).toBe(200 + 4);
    // Third call has 50 paths
    expect(devboxRunner.calls[2].length).toBe(50 + 4);
    // All paths are covered
    const allChecked = new Set([
      ...devboxRunner.calls[0].slice(4),
      ...devboxRunner.calls[1].slice(4),
      ...devboxRunner.calls[2].slice(4)
    ]);
    expect(allChecked.size).toBe(450);
    for (const p of allPaths) {
      expect(allChecked.has(p)).toBe(true);
    }
  });
});
