// Floating panels (spec 6.9, 2026-11-21): hovering pauses the countdown; minimizing re-stacks the panels.
// MOCK: the panel window is a recording fake and the cursor is a fake point; the real BrowserWindow and
// screen.getCursorScreenPoint() are exercised by tests/e2e/panels.spec.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PanelManager, type PanelWindow } from '../../../src/main/notify/panels';
import type { NotifyRequest } from '../../../src/main/core';

const AREA = { x: 0, y: 0, width: 1440, height: 900 };
// One panel sits at x 984..1424, y 744..884 (140 px high, 16 px margin).
const INSIDE = { x: 1000, y: 800 };
const OUTSIDE = { x: 10, y: 10 };

const req = (over: Partial<NotifyRequest> = {}): NotifyRequest => ({
  event: 'went-ahead',
  sessionId: 's1',
  askId: 'a1',
  title: 'schema',
  body: 'Should the permit export include cancelled works?',
  options: ['Yes', 'No'],
  ...over
});

describe('PanelManager hover and minimize', () => {
  type W = { id: string; bounds: { x: number; y: number; width: number; height: number } | null; closed: boolean; sent: string[] };
  let wins: W[];
  let pointer: { x: number; y: number };
  let polls: number;
  let pm: PanelManager;

  beforeEach(() => {
    vi.useFakeTimers();
    wins = [];
    pointer = OUTSIDE;
    polls = 0;
    pm = new PanelManager({
      open: (id): PanelWindow => {
        const w: W = { id, bounds: null, closed: false, sent: [] };
        wins.push(w);
        return { setBounds: (b) => (w.bounds = b), close: () => (w.closed = true), send: (m) => w.sent.push(m as string), setVisible: () => {} };
      },
      workArea: () => AREA,
      play: () => {},
      cursor: () => (polls++, pointer)
    });
  });
  afterEach(() => vi.useRealTimers());

  test('the pointer enters at 3 s of 9 s, stays 10 s, then leaves: the panel closes 6 s later, not before', () => {
    pm.show(req(), 'panel');
    const [w] = wins;
    vi.advanceTimersByTime(3000);
    pointer = INSIDE;
    vi.advanceTimersByTime(10_000);
    expect(w.closed).toBe(false);
    expect(w.sent).toEqual(['paused']);
    pointer = OUTSIDE;
    vi.advanceTimersByTime(5999);
    expect(w.closed).toBe(false);
    expect(w.sent).toEqual(['paused', 'resumed']);
    vi.advanceTimersByTime(1);
    expect(w.closed).toBe(true);
  });

  test('polling stops when no auto-closing panel is left', () => {
    pm.show(req(), 'panel');
    vi.advanceTimersByTime(9000);
    expect(wins[0].closed).toBe(true);
    const n = polls;
    expect(n).toBeGreaterThan(0);
    vi.advanceTimersByTime(5000);
    expect(polls).toBe(n);
  });

  test('a held panel is no longer polled', () => {
    pm.show(req(), 'panel');
    vi.advanceTimersByTime(1000);
    pm.hold(wins[0].id);
    const n = polls;
    vi.advanceTimersByTime(5000);
    expect(polls).toBe(n);
  });

  test('a panel that stays is never polled', () => {
    pm.show(req({ event: 'blocked' }), 'panel');
    pointer = INSIDE;
    vi.advanceTimersByTime(59_000); // before it is due to stack, when the pointer is checked once (panels-stack.test.ts)
    expect(polls).toBe(0);
    expect(wins[0].sent).toEqual([]);
  });

  test('minimize: the height change re-lays out the stack', () => {
    pm.show(req({ event: 'blocked' }), 'panel');
    pm.show(req({ event: 'blocked', askId: 'a2' }), 'panel');
    const [older, newer] = wins;
    expect(newer.bounds!.y).toBe(884 - 140 + 8 - 140); // windows overlap by their insets, leaving 8 px between cards
    pm.resize(older.id, 52); // minimized: a 36 px line plus the body's 8 px padding above and below
    expect(older.bounds).toEqual({ x: 984, y: 884 - 52, width: 440, height: 52 });
    expect(newer.bounds!.y).toBe(884 - 52 + 8 - 140);
  });
});
