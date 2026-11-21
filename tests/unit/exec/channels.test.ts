// ChannelLimit: the per-machine cap on ssh channels (final review Important 8). No mocks.
import { describe, expect, test } from 'vitest';
import { ChannelLimit } from '../../../src/main/exec/ssh';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Acquires and reports when it's granted. */
function take(l: ChannelLimit, stream: boolean) {
  const t = { granted: false, release: () => {} };
  void l.acquire(stream).then((release) => Object.assign(t, { granted: true, release }));
  return t;
}

describe('ChannelLimit', () => {
  test('grants up to max channels; the next waits for a release', async () => {
    const l = new ChannelLimit(3, 1);
    const held = [take(l, false), take(l, false), take(l, false)];
    const next = take(l, false);
    await tick();
    expect(held.map((t) => t.granted)).toEqual([true, true, true]);
    expect(next.granted).toBe(false);
    held[0].release();
    await tick();
    expect(next.granted).toBe(true);
  });

  test('streams take at most max - reserve, so a command still gets a channel', async () => {
    const l = new ChannelLimit(4, 2);
    const streams = [take(l, true), take(l, true), take(l, true)];
    const run = take(l, false);
    await tick();
    expect(streams.map((t) => t.granted)).toEqual([true, true, false]);
    expect(run.granted).toBe(true); // queued behind a waiting stream, and not held up by it
    streams[0].release();
    await tick();
    expect(streams[2].granted).toBe(true);
  });

  test('a release counts once', async () => {
    const l = new ChannelLimit(1, 0);
    const a = take(l, false);
    const b = take(l, false);
    const c = take(l, false);
    await tick();
    a.release();
    a.release();
    await tick();
    expect([b.granted, c.granted]).toEqual([true, false]);
  });

  test('the same host and control folder share one limit, the prober included', () => {
    const a = ChannelLimit.for('/tmp/ctl', 'box');
    expect(ChannelLimit.for('/tmp/ctl', 'box')).toBe(a);
    expect(ChannelLimit.for('/tmp/ctl', 'other')).not.toBe(a);
  });
});
