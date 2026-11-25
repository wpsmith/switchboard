// The shared gate lock (scripts/gate-lock.sh), run for real with sh on its own slot folder in a temp dir, so it never
// touches the slots real gates hold in /tmp. SB_GATE_WAIT_MAX makes a call that can't get a slot give up with exit 75,
// so a deadlock fails here as that exit code instead of hanging the run (a killed sh waiting on its child doesn't
// die, and its child would poll on as an orphan). No assertion is on wall-clock time, which a loaded Mac stretches.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.setConfig({ testTimeout: 30_000 });

const LOCK = path.resolve(import.meta.dirname, '../../scripts/gate-lock.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function slots(n = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-gate-test-'));
  dirs.push(dir);
  const prefix = path.join(dir, 'slot');
  const env = { ...process.env, SB_GATE_SLOTS: String(n), SB_GATE_LOCK_PREFIX: prefix, SB_GATE_POLL: '0.2', SB_GATE_WAIT_MAX: '15' };
  delete env.SB_GATE_HELD; // the test itself may run inside a held gate
  return { prefix, env };
}
const lock = (env: NodeJS.ProcessEnv, ...cmd: string[]) => spawnSync('sh', [LOCK, ...cmd], { env, encoding: 'utf8' });

describe('gate-lock.sh', () => {
  test('a nested call with one slot runs at once, inside the outer one, and the slot is freed after', () => {
    const { prefix, env } = slots(1);
    const r = lock(env, 'sh', LOCK, 'sh', '-c', 'echo "inner $SB_GATE_HELD"; ls -d "$SB_GATE_LOCK_PREFIX".*');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`inner 1\n${prefix}.1\n`); // one slot taken, by the outer call
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });

  test('two nested runs at once with two slots both finish (each holds one slot, not two)', async () => {
    const { env } = slots(2);
    const run = () => new Promise<number | null>((resolve) => {
      const p = spawn('sh', [LOCK, 'sh', LOCK, 'sleep', '1'], { env, stdio: 'ignore' });
      p.on('close', resolve);
    });
    expect(await Promise.all([run(), run()])).toEqual([0, 0]);
  });

  test('a separate caller waits while the slot is held, then runs', async () => {
    const { prefix, env } = slots(1);
    const log = `${prefix}.log`;
    const holder = spawn('sh', [LOCK, 'sh', '-c', `sleep 1; echo holder >> '${log}'`], { env, stdio: 'ignore' });
    const done = new Promise((r) => holder.on('close', r));
    for (const t0 = Date.now(); !fs.existsSync(`${prefix}.1/pid`); ) {
      if (Date.now() - t0 > 20_000) throw new Error('the holder never took the slot');
      await new Promise((r) => setTimeout(r, 20));
    }
    const r = lock(env, 'sh', '-c', `echo second >> '${log}'`);
    expect(r.status).toBe(0);
    await done;
    expect(fs.readFileSync(log, 'utf8')).toBe('holder\nsecond\n'); // it ran only once the holder was done
  });

  test('with no slot free, SB_GATE_WAIT_MAX gives up with 75 and runs nothing', () => {
    const { prefix, env } = slots(1);
    fs.mkdirSync(`${prefix}.1`);
    fs.writeFileSync(`${prefix}.1/pid`, `${process.pid}\n`); // held by this live process
    const r = lock({ ...env, SB_GATE_WAIT_MAX: '1' }, 'echo', 'ran');
    expect(r.status).toBe(75);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/gave up after 1s waiting for one of 1 slots/);
  });

  test("the command's exit code comes back, and the slot is freed", () => {
    const { prefix, env } = slots(1);
    expect(lock(env, 'sh', '-c', 'exit 7').status).toBe(7);
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });

  test('a slot whose holder is gone is taken over', () => {
    const { prefix, env } = slots(1);
    const gone = spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout.trim(); // a pid that has exited
    fs.mkdirSync(`${prefix}.1`);
    fs.writeFileSync(`${prefix}.1/pid`, `${gone}\n`);
    const r = lock(env, 'echo', 'ran');
    expect(r.stdout).toBe('ran\n');
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });
});
