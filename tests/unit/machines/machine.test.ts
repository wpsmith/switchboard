import { describe, expect, test } from 'vitest';
import { MachineMonitor, signInCommand } from '../../../src/main/machines/machine';
import type { CommandRunner, RunResult } from '../../../src/shared/types';

class FakeRunner implements CommandRunner {
  readonly machine = 'test-host';
  result: RunResult = { code: 0, stdout: '', stderr: '' };

  async run(_argv: string[], _opts?: { input?: string; timeoutMs?: number }): Promise<RunResult> {
    return this.result;
  }

  stream(_argv: string[], _onData: (chunk: string) => void): { stop(): void; done: Promise<RunResult> } {
    return { stop: () => {}, done: Promise.resolve(this.result) };
  }
}

describe('MachineMonitor', () => {
  test('expired-token stderr goes to signed-out', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 1, stdout: '', stderr: 'ExpiredToken: your session has expired' };

    const monitor = new MachineMonitor('test-host', runner, {
      now: () => 1000,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    const state = await monitor.probe();
    expect(state).toBe('signed-out');
    expect(monitor.state).toBe('signed-out');
  });

  test('timeout goes to unreachable', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 1, stdout: '', stderr: 'Connection timed out' };

    const monitor = new MachineMonitor('test-host', runner, {
      now: () => 1000,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    const state = await monitor.probe();
    expect(state).toBe('unreachable');
    expect(monitor.state).toBe('unreachable');
  });

  // remote.int on a loaded Mac: the first probe of a host whose sign-in expired timed out (no stderr), which read as
  // unreachable, and the next read signed-out: two notifications for one cause.
  test("a first probe that fails unnamed stays connecting; the next decides, and a second unnamed one is unreachable", async () => {
    const runner = new FakeRunner();
    const changes: string[] = [];
    const expired = new MachineMonitor('test-host', runner, { now: () => 1000, backoffMs: [5000] });
    expired.onChange(() => changes.push(expired.state));
    runner.result = { code: 124, stdout: '', stderr: '' }; // our own 15 s timeout
    expect(await expired.probe()).toBe('connecting');
    runner.result = { code: 255, stdout: '', stderr: 'ExpiredToken: your session has expired' };
    expect(await expired.probe()).toBe('signed-out');
    expect(changes).toEqual(['signed-out']);

    const down = new MachineMonitor('test-host', runner, { now: () => 1000, backoffMs: [5000] });
    runner.result = { code: 124, stdout: '', stderr: '' };
    expect(await down.probe()).toBe('connecting');
    expect(await down.probe()).toBe('unreachable');
  });

  test('success goes to connected', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 0, stdout: '', stderr: '' };

    const monitor = new MachineMonitor('test-host', runner, {
      now: () => 1000,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    const state = await monitor.probe();
    expect(state).toBe('connected');
    expect(monitor.state).toBe('connected');
  });

  test('backoff follows [5000, 15000, 60000, 300000] and stays at 300s', () => {
    const runner = new FakeRunner();
    const monitor = new MachineMonitor('test-host', runner, {
      now: () => 1000,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    // First call should use 5000ms backoff
    const backoff1 = monitor.nextBackoffMs();
    expect(backoff1).toBe(5000);

    // Second call should use 15000ms
    const backoff2 = monitor.nextBackoffMs();
    expect(backoff2).toBe(15000);

    // Third call should use 60000ms
    const backoff3 = monitor.nextBackoffMs();
    expect(backoff3).toBe(60000);

    // Fourth call should use 300000ms
    const backoff4 = monitor.nextBackoffMs();
    expect(backoff4).toBe(300000);

    // Fifth and beyond should stay at 300000ms
    const backoff5 = monitor.nextBackoffMs();
    expect(backoff5).toBe(300000);

    const backoff6 = monitor.nextBackoffMs();
    expect(backoff6).toBe(300000);
  });

  test('a successful probe resets the backoff, so the next outage starts again at 5 s', async () => {
    const runner = new FakeRunner();
    const monitor = new MachineMonitor('test-host', runner, { now: () => 1000, backoffMs: [5000, 15000, 60000, 300000] });
    runner.result = { code: 255, stdout: '', stderr: 'Connection timed out' };
    await monitor.probe();
    monitor.nextBackoffMs();
    expect(monitor.nextBackoffMs()).toBe(15000);
    runner.result = { code: 0, stdout: '', stderr: '' };
    await monitor.probe();
    expect(monitor.nextBackoffMs()).toBe(5000);
  });

  test('wake() resets backoff and probes at once', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 1, stdout: '', stderr: 'Connection timed out' };

    let now = 1000;
    const monitor = new MachineMonitor('test-host', runner, {
      now: () => now,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    // Progress through backoff
    monitor.nextBackoffMs();
    monitor.nextBackoffMs();
    monitor.nextBackoffMs();

    // Should be at 300000ms backoff now
    expect(monitor.nextBackoffMs()).toBe(300000);

    // Wake should reset backoff
    await monitor.wake();

    // After wake, backoff should be reset to first value
    const backoff = monitor.nextBackoffMs();
    expect(backoff).toBe(5000);
  });

  test('onChange callback is called when state changes', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 0, stdout: '', stderr: '' };

    const monitor = new MachineMonitor('test-host', runner, {
      now: () => 1000,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    let callbackCalled = false;
    monitor.onChange(() => {
      callbackCalled = true;
    });

    await monitor.probe();
    expect(callbackCalled).toBe(true);
  });

  test('since timestamp is updated when state changes', async () => {
    const runner = new FakeRunner();
    runner.result = { code: 0, stdout: '', stderr: '' };

    let now = 1000;
    const monitor = new MachineMonitor('test-host', runner, {
      now: () => now,
      backoffMs: [5000, 15000, 60000, 300000]
    });

    await monitor.probe();
    expect(monitor.since).toBe(1000);

    // Change state
    now = 2000;
    runner.result = { code: 1, stdout: '', stderr: 'Connection timed out' };
    await monitor.probe();
    expect(monitor.since).toBe(2000);
  });
});

describe('signInCommand', () => {
  test('returns aws sso login command with profile', () => {
    expect(signInCommand('dev-profile')).toBe('aws sso login --profile dev-profile');
  });

  test('returns aws sso login without profile when undefined', () => {
    expect(signInCommand()).toBe('aws sso login');
  });
});
