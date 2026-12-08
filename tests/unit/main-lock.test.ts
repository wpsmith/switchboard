// The one-merger-into-main lock (scripts/main-lock.sh), run for real with sh on a lock folder in a temp dir, so it
// never touches the real /tmp/switchboard-main.lock. Like tests/unit/gate-lock.test.ts, nothing waits on a time
// budget: a waiting acquire is seen by the line it prints on stderr.
import { afterEach, describe, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/main-lock.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function lockDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-main-lock-test-'));
  dirs.push(dir);
  const lock = path.join(dir, 'main.lock');
  return { lock, env: { ...process.env, SB_MAIN_LOCK: lock, SB_MAIN_LOCK_POLL: '0.2' } };
}
type Run = { out: () => string; err: () => string; closed: () => boolean; done: Promise<number | null> };
function run(env: NodeJS.ProcessEnv, ...args: string[]): Run {
  const p = spawn('sh', [SCRIPT, ...args], { env });
  let out = '';
  let err = '';
  let closed = false;
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const done = new Promise<number | null>((resolve) => p.on('close', (c) => { closed = true; resolve(c); }));
  return { out: () => out, err: () => err, closed: () => closed, done };
}
async function until(f: () => boolean) {
  while (!f()) await new Promise((r) => setTimeout(r, 50));
}

describe('main-lock.sh', { timeout: 300_000 }, () => {
  test('acquire, status, release', async () => {
    const { lock, env } = lockDir();
    let r = run(env, 'status', 'a');
    expect([await r.done, r.out()]).toEqual([0, 'free\n']);
    r = run(env, 'acquire', 'a');
    expect([await r.done, r.out()]).toEqual([0, 'acquired by a\n']);
    expect(fs.readFileSync(path.join(lock, 'owner'), 'utf8')).toBe('a\n');
    r = run(env, 'status', 'x');
    expect(await r.done).toBe(0);
    expect(r.out()).toMatch(/^held by a since \d+\n$/);
    r = run(env, 'acquire', 'a');
    expect([await r.done, r.out()]).toEqual([0, 'already held by a\n']);
    r = run(env, 'release', 'a');
    expect([await r.done, r.out()]).toEqual([0, 'released by a\n']);
    expect(fs.existsSync(lock)).toBe(false);
  });

  test('only the owner can release', async () => {
    const { env } = lockDir();
    await run(env, 'acquire', 'a').done;
    const r = run(env, 'release', 'b');
    expect([await r.done, r.out()]).toEqual([1, 'not held by b (owner: a)\n']);
    expect(await run(env, 'release', 'a').done).toBe(0);
  });

  test('a second owner says it is waiting, and gets the lock once the first releases it', async () => {
    const { lock, env } = lockDir();
    await run(env, 'acquire', 'a').done;
    const b = run(env, 'acquire', 'b');
    await until(() => /main-lock: held by a since \d+; waiting/.test(b.err()) || b.closed());
    expect(b.closed(), `b didn't wait: ${b.out()}`).toBe(false);
    expect(await run(env, 'release', 'a').done).toBe(0);
    expect([await b.done, b.out()]).toEqual([0, 'acquired by b\n']);
    expect(fs.readFileSync(path.join(lock, 'owner'), 'utf8')).toBe('b\n');
  });

  test('a lock older than the stale age is taken over', async () => {
    const { lock, env } = lockDir();
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'owner'), 'gone\n');
    fs.writeFileSync(path.join(lock, 'since'), `${Math.floor(Date.now() / 1000) - 10_801}\n`); // 3 h and 1 s ago
    const r = run(env, 'acquire', 'b');
    expect(await r.done).toBe(0);
    expect(r.out()).toBe('stale lock from gone; taking it\nacquired by b\n');
    expect(fs.readFileSync(path.join(lock, 'owner'), 'utf8')).toBe('b\n');
  });

  test("a lock folder with no files, older than the stale age, is taken over (macOS's /tmp cleanup leaves the folder)", async () => {
    const { lock, env } = lockDir();
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 10_801_000);
    fs.utimesSync(lock, old, old);
    const r = run(env, 'acquire', 'b');
    expect(await r.done).toBe(0);
    expect(r.out()).toBe('stale lock from ; taking it\nacquired by b\n');
  });

  test('a bad command is a usage error', async () => {
    const { env } = lockDir();
    const r = run(env, 'grab', 'a');
    expect(await r.done).toBe(2);
    expect(r.err()).toMatch(/usage/);
  });
});
