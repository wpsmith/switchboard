// The shared gate lock (scripts/gate-lock.sh), run for real with sh on its own slot folder in a temp dir, so it never
// touches the slots real gates hold in /tmp.
// Nothing here has a time budget: on a loaded Mac spawning one sh can take seconds. Each test waits on what the script
// itself shows: a slot folder and its pid file appearing or going, a command's own output, and the line it prints on
// stderr once all slots are busy. A nested call that prints that line has deadlocked (it isn't re-entrant); the test
// then frees the slots so both processes end by themselves (nothing is killed) and fails. The describe's timeout, and
// SB_GATE_WAIT_MAX in the env, are only backstops against a broken test.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK = path.resolve(import.meta.dirname, '../../scripts/gate-lock.sh');
const WAITING = /gate-lock: all \d+ slots busy .*; waiting/;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function slots(n = 1) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-gate-test-'));
  dirs.push(dir);
  const prefix = path.join(dir, 'slot');
  const env: NodeJS.ProcessEnv = { ...process.env, SB_GATE_SLOTS: String(n), SB_GATE_LOCK_PREFIX: prefix, SB_GATE_POLL: '0.2', SB_GATE_WAIT_MAX: '600' };
  delete env.SB_GATE_HELD; // the test itself may run inside a held gate
  const free = () => {
    for (let i = 1; i <= n; i++) {
      fs.rmSync(`${prefix}.${i}/pid`, { force: true });
      fs.rmSync(`${prefix}.${i}`, { recursive: true, force: true });
    }
  };
  return { dir, prefix, env, free };
}

type Run = { out: () => string; err: () => string; closed: () => boolean; done: Promise<number | null> };
function start(env: NodeJS.ProcessEnv, ...cmd: string[]): Run {
  const p = spawn('sh', [LOCK, ...cmd], { env });
  let out = '';
  let err = '';
  let closed = false;
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const done = new Promise<number | null>((resolve) => p.on('close', (code) => { closed = true; resolve(code); }));
  return { out: () => out, err: () => err, closed: () => closed, done };
}
const tick = () => new Promise((r) => setTimeout(r, 50));
// A shell loop that waits for `cond`, but gives up after 10 minutes, so a test that fails or times out can't leave a
// process polling for good on a folder its afterEach has removed.
const waitFor = (cond: string) => `i=0; until ${cond} || [ $i -ge 6000 ]; do i=$((i + 1)); sleep 0.1; done`;
async function until(f: () => boolean) {
  while (!f()) await tick();
}
// Waits for every run to end. If one says it's waiting, the slots are freed so it (and what holds it) can finish,
// and the result says so.
async function settle(runs: Run[], free: () => void): Promise<{ codes: (number | null)[]; waited: boolean }> {
  let waited = false;
  while (!runs.every((r) => r.closed())) {
    if (!waited && runs.some((r) => WAITING.test(r.err()))) { waited = true; free(); }
    await tick();
  }
  return { codes: await Promise.all(runs.map((r) => r.done)), waited };
}

describe('gate-lock.sh', { timeout: 300_000 }, () => {
  test('a nested call with one slot runs at once, inside the outer one, and the slot is freed after', async () => {
    const { prefix, env, free } = slots(1);
    const r = start(env, 'sh', LOCK, 'sh', '-c', 'echo "inner $SB_GATE_HELD"; ls -d "$SB_GATE_LOCK_PREFIX".*');
    const { codes, waited } = await settle([r], free);
    expect(waited, `the nested call waited for a slot (not re-entrant): ${r.err()}`).toBe(false);
    expect(codes, r.err()).toEqual([0]);
    expect(r.out()).toBe(`inner 1\n${prefix}.1\n`); // one slot taken, by the outer call
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });

  test('two nested runs at once with two slots both finish (each holds one slot, not two)', async () => {
    const { dir, prefix, env, free } = slots(2);
    // Each outer call, once it holds its slot, leaves a mark and waits for the other's, so both hold a slot before
    // either nests: the overlap two gates once deadlocked on. (Marks, not the slot folders: a slot goes as soon as
    // its run ends, and a poll could miss the moment both were there.)
    const barrier = (me: string) =>
      `touch '${dir}/in.${me}'; ${waitFor(`{ [ -e '${dir}/in.a' ] && [ -e '${dir}/in.b' ]; }`)}`;
    const runs = ['a', 'b'].map((me) => start(env, 'sh', '-c', `${barrier(me)}; exec sh '${LOCK}' sh -c 'echo "held $SB_GATE_HELD"'`));
    const { codes, waited } = await settle(runs, free);
    expect(waited, `a nested call waited for a slot (not re-entrant): ${runs.map((r) => r.err()).join(' | ')}`).toBe(false);
    expect(codes).toEqual([0, 0]);
    expect(runs.map((r) => r.out())).toEqual(['held 1\n', 'held 1\n']);
    expect([1, 2].some((i) => fs.existsSync(`${prefix}.${i}`))).toBe(false);
  });

  test('a separate caller says it is waiting while the slot is held, then runs after the holder', async () => {
    const { dir, prefix, env } = slots(1);
    const log = path.join(dir, 'log');
    const release = path.join(dir, 'release');
    const holder = start(env, 'sh', '-c', `${waitFor(`[ -e '${release}' ]`)}; echo holder >> '${log}'`);
    await until(() => fs.existsSync(`${prefix}.1/pid`)); // the holder has the slot
    const second = start(env, 'sh', '-c', `echo second >> '${log}'`);
    await until(() => WAITING.test(second.err()) || second.closed());
    expect(second.closed(), `the second caller didn't wait: ${second.err()}`).toBe(false);
    fs.writeFileSync(release, '');
    expect(await holder.done).toBe(0);
    expect(await second.done).toBe(0);
    expect(fs.readFileSync(log, 'utf8')).toBe('holder\nsecond\n');
  });

  test('with no slot free, SB_GATE_WAIT_MAX gives up with 75 and runs nothing', async () => {
    const { prefix, env } = slots(1);
    fs.mkdirSync(`${prefix}.1`);
    fs.writeFileSync(`${prefix}.1/pid`, `${process.pid}\n`); // held by this live process
    const r = start({ ...env, SB_GATE_WAIT_MAX: '1' }, 'echo', 'ran');
    expect(await r.done).toBe(75);
    expect(r.out()).toBe('');
    expect(r.err()).toMatch(/gave up after 1s waiting for one of 1 slots/);
  });

  test('run inside a held gate (SB_GATE_HELD=1, as in a gate run), these tests still take their own slots', async () => {
    vi.stubEnv('SB_GATE_HELD', '1');
    try {
      const { prefix, env } = slots(1);
      expect(env.SB_GATE_HELD).toBeUndefined();
      const r = start(env, 'sh', '-c', 'echo "held $SB_GATE_HELD"; ls -d "$SB_GATE_LOCK_PREFIX".*');
      expect(await r.done).toBe(0);
      expect(r.out()).toBe(`held 1\n${prefix}.1\n`); // it took slot 1 of its own folder, not passed straight through
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("the command's exit code comes back, and the slot is freed", async () => {
    const { prefix, env } = slots(1);
    expect(await start(env, 'sh', '-c', 'exit 7').done).toBe(7);
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });

  test('a slot whose holder is gone is taken over', async () => {
    const { prefix, env } = slots(1);
    // A pid that has exited. The timeout turns a machine-wide exec stall into this test's own failure, not a hung worker.
    const exited = spawnSync('sh', ['-c', 'echo $$'], { encoding: 'utf8', timeout: 60_000 });
    expect(exited.error, 'spawning sh for a pid stalled').toBeUndefined();
    const gone = exited.stdout.trim();
    fs.mkdirSync(`${prefix}.1`);
    fs.writeFileSync(`${prefix}.1/pid`, `${gone}\n`);
    const r = start(env, 'echo', 'ran');
    expect(await r.done).toBe(0);
    expect(r.out()).toBe('ran\n');
    expect(fs.existsSync(`${prefix}.1`)).toBe(false);
  });

  test('a slot with no pid file, older than a minute, is taken over (macOS cleans old /tmp files but leaves the folder)', async () => {
    const { prefix, env } = slots(1);
    fs.mkdirSync(`${prefix}.1`);
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(`${prefix}.1`, old, old);
    const r = start(env, 'echo', 'ran');
    expect(await r.done).toBe(0);
    expect(r.out()).toBe('ran\n');
  });
});
