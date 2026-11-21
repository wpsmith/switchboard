import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawn } from 'child_process';
import { createConnection } from 'net';
import type { HookMessage } from '../../../src/shared/types.js';
import { startHookServer } from '../../../src/main/notify/hook-server.js';

describe('startHookServer', { timeout: 20_000 }, () => {
  let tmpDir: string;
  let sockPath: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'hook-server-test-'));
    sockPath = join(tmpDir, 'hook.sock');
  });

  afterEach(() => {
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('receives HookMessage from switchboard-hook script with Claude Code real input', async () => {
    const messages: HookMessage[] = [];
    const server = await startHookServer(sockPath, (msg) => {
      messages.push(msg);
    });

    // Claude Code 2.1.x sends snake_case fields
    const hookInput = JSON.stringify({
      session_id: 'test-session-123',
      hook_event_name: 'Notification',
      message: 'Claude needs your permission to use Bash',
      cwd: '/tmp/test'
    });

    const hookScript = join(
      process.cwd(),
      'src/hook/switchboard-hook.ts'
    );

    const hookProc = spawn('node', ['--experimental-strip-types', hookScript, 'notification'], {
      env: {
        ...process.env,
        SWITCHBOARD_HOOK_SOCKET: sockPath,
        TMUX_PANE: '%42'
      },
      stdio: ['pipe', 'inherit', 'inherit']
    });

    hookProc.stdin.write(hookInput);
    hookProc.stdin.end();

    await new Promise((resolve) => {
      hookProc.on('exit', resolve);
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      event: 'notification',
      sessionId: 'test-session-123',
      message: 'Claude needs your permission to use Bash',
      cwd: '/tmp/test',
      env: {
        TMUX_PANE: '%42'
      }
    });

    await server.close();
  });

  it('receives stop event from Claude Code real input', async () => {
    const messages: HookMessage[] = [];
    const server = await startHookServer(sockPath, (msg) => {
      messages.push(msg);
    });

    const hookInput = JSON.stringify({
      session_id: 'abc',
      hook_event_name: 'Stop',
      cwd: '/tmp/x'
    });

    const hookScript = join(
      process.cwd(),
      'src/hook/switchboard-hook.ts'
    );

    const hookProc = spawn('node', ['--experimental-strip-types', hookScript, 'stop'], {
      env: {
        ...process.env,
        SWITCHBOARD_HOOK_SOCKET: sockPath
      },
      stdio: ['pipe', 'inherit', 'inherit']
    });

    hookProc.stdin.write(hookInput);
    hookProc.stdin.end();

    await new Promise((resolve) => {
      hookProc.on('exit', resolve);
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      event: 'stop',
      sessionId: 'abc',
      cwd: '/tmp/x'
    });

    await server.close();
  });

  it('supports old camelCase input for back-compat', async () => {
    const messages: HookMessage[] = [];
    const server = await startHookServer(sockPath, (msg) => {
      messages.push(msg);
    });

    const hookInput = JSON.stringify({
      event: 'stop',
      sessionId: 'test-session-123',
      message: 'Task completed',
      cwd: '/tmp/test',
      tty: '/dev/ttys001'
    });

    const hookScript = join(
      process.cwd(),
      'src/hook/switchboard-hook.ts'
    );

    const hookProc = spawn('node', ['--experimental-strip-types', hookScript], {
      env: {
        ...process.env,
        SWITCHBOARD_HOOK_SOCKET: sockPath,
        TMUX_PANE: '%42'
      },
      stdio: ['pipe', 'inherit', 'inherit']
    });

    hookProc.stdin.write(hookInput);
    hookProc.stdin.end();

    await new Promise((resolve) => {
      hookProc.on('exit', resolve);
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      event: 'stop',
      sessionId: 'test-session-123',
      message: 'Task completed',
      cwd: '/tmp/test',
      env: {
        TMUX_PANE: '%42'
      },
      tty: '/dev/ttys001'
    });

    await server.close();
  });

  it('can be closed cleanly', async () => {
    const server = await startHookServer(sockPath, () => {});
    await expect(server.close()).resolves.toBeUndefined();
  });

  it('close() does not wait for a hook client that keeps its connection open (quit must not hang, T22)', async () => {
    const server = await startHookServer(sockPath, () => {});
    const client = createConnection(sockPath);
    await new Promise((r) => client.once('connect', r));
    client.on('error', () => {});
    const t0 = Date.now();
    const closed = await Promise.race([server.close().then(() => true), new Promise((r) => setTimeout(() => r(false), 1000))]);
    client.destroy();
    expect(closed, 'closed within 1 s').toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('switchboard-hook script', { timeout: 20_000 }, () => {
  it('exits 0 without connecting when CLAUDE_CODE_ENTRYPOINT=sdk-cli', async () => {
    const hookScript = join(
      process.cwd(),
      'src/hook/switchboard-hook.ts'
    );

    const proc = spawn('node', ['--experimental-strip-types', hookScript], {
      env: {
        ...process.env,
        CLAUDE_CODE_ENTRYPOINT: 'sdk-cli'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    proc.stdin.write(JSON.stringify({
      event: 'stop',
      sessionId: 'test',
      message: 'test',
      cwd: '/tmp',
      tty: null
    }));
    proc.stdin.end();

    const exitCode = await new Promise<number>((resolve) => {
      proc.on('exit', (code) => resolve(code ?? 0));
    });

    expect(exitCode).toBe(0);
  });

  it('exits about as fast as bare node when no socket exists', async () => {
    const hookScript = join(process.cwd(), 'src/hook/switchboard-hook.ts');
    const env = { ...process.env, SWITCHBOARD_HOOK_SOCKET: '/tmp/nonexistent-socket-' + Math.random() };
    const timeRun = async (args: string[], input?: string): Promise<{ ms: number; code: number }> => {
      const start = Date.now();
      const p = spawn('node', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
      if (input) p.stdin.write(input);
      p.stdin.end();
      const code = await new Promise<number>((resolve) => p.on('exit', (c) => resolve(c ?? 0)));
      return { ms: Date.now() - start, code };
    };
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    // Alternate the baseline (the same node flags, doing nothing) with the hook, so both see the same machine load.
    const base: number[] = [], hook: number[] = [];
    for (let i = 0; i < 3; i++) {
      base.push((await timeRun(['--experimental-strip-types', '-e', '0'])).ms);
      const r = await timeRun(['--experimental-strip-types', hookScript], JSON.stringify({ session_id: 'test', hook_event_name: 'Stop' }));
      expect(r.code).toBe(0);
      hook.push(r.ms);
    }
    expect(median(hook)).toBeLessThan(median(base) + 500);
  });
});
