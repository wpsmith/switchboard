// Floating panels (spec 6.9, 2026-12-02): a panel that stays moves into the stack at the bottom-right after
// notify.stackAfterSec, as a one-line row; past STACK_ROWS rows the oldest fold into a "+N more" row.
// MOCK: the panel window is a recording fake and the cursor is a fake point; the real BrowserWindow is
// exercised by tests/e2e/panels.spec.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { arrange, MORE_ID, PanelManager, STACK_ROWS, type PanelWindow } from '../../../src/main/notify/panels';
import type { PanelState } from '../../../src/shared/ipc';
import type { NotifyRequest } from '../../../src/main/core';

const AREA = { x: 0, y: 0, width: 1440, height: 900 };
const LINE = 52; // a one-line row: the 36 px line plus the body's 8 px padding above and below
const BOTTOM = 884; // AREA's bottom less the 16 px margin
const STEP = -8; // neighbouring windows overlap by their insets, leaving the cards 8 px apart

describe('arrange: where each panel goes', () => {
  const p = (stacked: boolean, height = 140) => ({ stacked, height });

  test('no stack: the panels sit as they always have, oldest at the bottom', () => {
    const { rects, more } = arrange([p(false, 100), p(false, 80)], LINE, AREA);
    expect(rects.map((r) => r && r.y)).toEqual([BOTTOM - 100, BOTTOM - 100 - STEP - 80]);
    expect(more).toBeNull();
  });

  test('stacked rows sit at the bottom, oldest lowest, and newer panels above them, whatever the arrival order', () => {
    // arrival order: fresh A, stacked B, fresh C, stacked D
    const { rects } = arrange([p(false, 140), p(true, LINE), p(false, 120), p(true, LINE)], LINE, AREA);
    const ys = rects.map((r) => r!.y);
    expect(ys[1]).toBe(BOTTOM - LINE); // B
    expect(ys[3]).toBe(ys[1] - STEP - LINE); // D, on B
    expect(ys[0]).toBe(ys[3] - STEP - 140); // A, on the stack
    expect(ys[2]).toBe(ys[0] - STEP - 120); // C, newest on top
    expect(rects.every((r) => r!.x === 984 && r!.width === 440)).toBe(true);
  });

  test(`up to ${STACK_ROWS} stacked rows show; one more folds the oldest into a "+N more" row at the bottom`, () => {
    const four = arrange(Array.from({ length: STACK_ROWS }, () => p(true, LINE)), LINE, AREA);
    expect(four.rects.every(Boolean)).toBe(true);
    expect(four.more).toBeNull();

    const six = arrange(Array.from({ length: 6 }, () => p(true, LINE)), LINE, AREA);
    expect(six.rects.map(Boolean)).toEqual([false, false, false, true, true, true]);
    expect(six.more).toEqual({ count: 3, rect: { x: 984, y: BOTTOM - LINE, width: 440, height: LINE } });
    expect(six.rects[3]!.y).toBe(BOTTOM - LINE - STEP - LINE); // on the "+3 more" row
  });

  test('the stack follows a work area that does not start at 0,0', () => {
    const { rects } = arrange([p(true, 50)], LINE, { x: 1440, y: 25, width: 800, height: 600 });
    expect(rects[0]).toEqual({ x: 1440 + 800 - 440 - 16, y: 25 + 600 - 16 - 50, width: 440, height: 50 });
  });
});

const req = (over: Partial<NotifyRequest> = {}): NotifyRequest => ({
  event: 'blocked',
  sessionId: 's1',
  askId: 'a1',
  title: 'schema',
  body: 'Waiting for you to confirm the schema before I continue.',
  options: ['Yes', 'No'],
  ...over
});

describe('PanelManager: moving into the stack', () => {
  type W = { id: string; bounds: { x: number; y: number; width: number; height: number } | null; closed: boolean; sent: PanelState[]; visible: boolean };
  let wins: W[];
  let mores: W[];
  let sounds: string[];
  let pointer: { x: number; y: number };
  let area: typeof AREA;
  let pm: PanelManager;

  const fake = (id: string, list: W[]): PanelWindow => {
    const w: W = { id, bounds: null, closed: false, sent: [], visible: true };
    list.push(w);
    return { setBounds: (b) => (w.bounds = b), close: () => (w.closed = true), send: (m) => w.sent.push(m), setVisible: (v) => (w.visible = v) };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    wins = [];
    mores = [];
    sounds = [];
    pointer = { x: 0, y: 0 };
    area = AREA;
    pm = new PanelManager({
      open: (id) => fake(id, wins),
      openMore: () => fake(MORE_ID, mores),
      workArea: () => area,
      play: (s) => sounds.push(s),
      cursor: () => pointer
    });
  });
  afterEach(() => vi.useRealTimers());

  /** The page has loaded and measured itself (it does so at once, and again after it shrinks to a line). */
  const loaded = (w: W, h = 140) => pm.resize(w.id, h);

  test('a blocked panel keeps its place for the first minute, then is told to stack', () => {
    pm.show(req(), 'panel', 60);
    const [w] = wins;
    loaded(w);
    const first = w.bounds;
    vi.advanceTimersByTime(59_999);
    expect(w.sent).toEqual([]);
    expect(w.bounds).toEqual(first);
    vi.advanceTimersByTime(1);
    expect(w.sent).toEqual(['stacked']);
    loaded(w, LINE);
    expect(w.bounds).toEqual({ x: 984, y: BOTTOM - LINE, width: 440, height: LINE });
  });

  test('notify.stackAfterSec: 0 stacks at once, told as soon as the page has loaded', () => {
    pm.show(req(), 'panel', 0);
    const [w] = wins;
    vi.advanceTimersByTime(0);
    expect(w.sent).toEqual([]); // the page isn't listening yet
    loaded(w);
    expect(w.sent).toEqual(['stacked']);
  });

  test('a panel that closes by itself never stacks', () => {
    pm.show(req({ event: 'went-ahead' }), 'panel', 0);
    loaded(wins[0]);
    vi.advanceTimersByTime(5000);
    expect(wins[0].sent).toEqual([]);
  });

  test('a panel being answered (held) never stacks', () => {
    pm.show(req(), 'panel', 60);
    loaded(wins[0]);
    vi.advanceTimersByTime(59_900);
    pm.hold(wins[0].id); // a quick answer, or Reply, right at the mark
    vi.advanceTimersByTime(10_000);
    expect(wins[0].sent).toEqual([]);
  });

  test('it never moves from under the pointer: it waits until the pointer leaves', () => {
    pm.show(req(), 'panel', 60);
    const [w] = wins;
    loaded(w);
    pointer = { x: 1000, y: 800 }; // over it, about to click
    vi.advanceTimersByTime(65_000);
    expect(w.sent).toEqual([]);
    pointer = { x: 0, y: 0 };
    vi.advanceTimersByTime(1000);
    expect(w.sent).toEqual(['stacked']);
  });

  test('a new panel opens above the stack, where a new one always has', () => {
    pm.show(req(), 'panel', 60);
    loaded(wins[0]);
    vi.advanceTimersByTime(60_000);
    loaded(wins[0], LINE);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    loaded(wins[1]);
    expect(wins[1].bounds!.y).toBe(BOTTOM - LINE - STEP - 140);
  });

  test('five stacked: the two oldest hide behind "+2 more"; closing a row brings one back and the count follows', () => {
    for (let i = 0; i < 5; i++) {
      pm.show(req({ askId: `a${i}` }), 'panel', 60);
      loaded(wins[i]);
      vi.advanceTimersByTime(1000);
    }
    vi.advanceTimersByTime(60_000);
    wins.forEach((w) => loaded(w, LINE));
    expect(wins.map((w) => w.visible)).toEqual([false, false, true, true, true]);
    expect(mores).toHaveLength(1);
    const [more] = mores;
    pm.resize(MORE_ID, LINE);
    expect(more.bounds).toEqual({ x: 984, y: BOTTOM - LINE, width: 440, height: LINE });
    expect(more.sent).toContainEqual({ more: 2 });

    pm.dismiss(wins[4].id); // the newest row closes; the gap closes up and the next oldest comes back
    expect(wins.slice(0, 4).map((w) => w.visible)).toEqual([true, true, true, true]);
    expect(more.closed).toBe(true); // four rows fit
    expect(wins[0].bounds!.y).toBe(BOTTOM - LINE);
    expect(wins[3].bounds!.y).toBe(BOTTOM - 4 * LINE + 3 * -STEP);
  });

  test('a reminder for a stacked ask brings its panel back out, on top, with its sound; it stacks again later', () => {
    pm.show(req(), 'panel', 60);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    wins.forEach((w) => loaded(w));
    vi.advanceTimersByTime(60_000);
    wins.forEach((w) => loaded(w, LINE));
    pm.show(req({ event: 'reminder' }), 'panel+sound', 60);
    expect(wins).toHaveLength(2); // no second panel for the ask
    expect(wins[0].sent).toEqual(['stacked', 'unstacked']);
    expect(sounds).toEqual(['Glass']);
    loaded(wins[0]);
    expect(wins[0].bounds!.y).toBe(BOTTOM - LINE - STEP - 140); // above a2's row
    vi.advanceTimersByTime(60_000);
    expect(wins[0].sent).toEqual(['stacked', 'unstacked', 'stacked']);
  });

  test('a reminder for an ask whose panel has not stacked yet changes nothing, as before', () => {
    pm.show(req(), 'panel', 60);
    loaded(wins[0]);
    pm.show(req({ event: 'reminder' }), 'panel+sound', 60);
    expect(wins).toHaveLength(1);
    expect(wins[0].sent).toEqual([]);
    expect(sounds).toEqual([]);
  });

  test('a dismissed panel never stacks, and relayout keeps the stack on a changed work area', () => {
    pm.show(req(), 'panel', 60);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    wins.forEach((w) => loaded(w));
    pm.dismiss(wins[0].id);
    vi.advanceTimersByTime(60_000);
    expect(wins[0].sent).toEqual([]);
    loaded(wins[1], LINE);
    area = { x: 0, y: 0, width: 1280, height: 800 }; // the display went, or the Dock moved
    pm.layout();
    expect(wins[1].bounds).toEqual({ x: 1280 - 440 - 16, y: 800 - 16 - LINE, width: 440, height: LINE });
  });
});
