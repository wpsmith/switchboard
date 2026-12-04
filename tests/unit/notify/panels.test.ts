// Floating panels (spec 6.9): stacking, which deliveries open a window, sounds and auto-close.
// MOCK: the panel window and the sound player are recording fakes; the real BrowserWindow and afplay are
// exercised by tests/e2e/panels.spec.ts (with a stub afplay on PATH, so no test plays a real sound).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { decisionFor, deliveryFor, PANEL_INSET, PanelManager, stackPositions, type PanelWindow } from '../../../src/main/notify/panels';
import { playSound } from '../../../src/main/notify/sounds';
import type { NotifyRequest } from '../../../src/main/core';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { Snapshot } from '../../../src/shared/types';

const AREA = { x: 0, y: 0, width: 1440, height: 900 };

test('stackPositions: bottom-right of the work area, index 0 at the bottom, measured from the top', () => {
  expect(stackPositions([100, 80], AREA)).toEqual([
    { x: 984, y: 784 },
    { x: 984, y: 712 }
  ]);
});

test('stackPositions leaves the same 8 px between the visible cards, whatever their heights', () => {
  // Each window is its card plus PANEL_INSET of transparent shadow room on every side, so windows overlap
  // by 2 * PANEL_INSET - 8 and the cards end up 8 px apart: a minimized line, a long panel, a short one.
  const heights = [52, 240, 120];
  const pos = stackPositions(heights, AREA);
  expect(pos.map((p) => p.y)).toEqual([832, 600, 488]);
  const cards = pos.map((p, i) => ({ top: p.y + PANEL_INSET, bottom: p.y + heights[i]! - PANEL_INSET }));
  expect(cards[0]!.top - cards[1]!.bottom).toBe(8);
  expect(cards[1]!.top - cards[2]!.bottom).toBe(8);
});

test('stackPositions follows a work area that does not start at 0,0', () => {
  expect(stackPositions([50], { x: 100, y: 25, width: 800, height: 600 })).toEqual([{ x: 444, y: 559 }]);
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

describe('PanelManager', () => {
  let opened: { id: string; n: NotifyRequest; closeMs: number | null; bounds: unknown; closed: boolean }[];
  let sounds: string[];
  let pm: PanelManager;

  beforeEach(() => {
    vi.useFakeTimers();
    opened = [];
    sounds = [];
    pm = new PanelManager({
      open: (id, n, closeMs): PanelWindow => {
        const w = { id, n, closeMs, bounds: null as unknown, closed: false };
        opened.push(w);
        return { setBounds: (b) => (w.bounds = b), close: () => (w.closed = true), send: () => {} };
      },
      workArea: () => AREA,
      play: (name) => sounds.push(name),
      cursor: () => ({ x: 0, y: 0 })
    });
  });
  afterEach(() => vi.useRealTimers());

  const open = () => opened.filter((w) => !w.closed);

  test('badge and off deliveries create no window and play nothing', () => {
    pm.show(req(), 'badge');
    pm.show(req({ askId: 'a2' }), 'off');
    expect(opened).toEqual([]);
    expect(sounds).toEqual([]);
  });

  test('panel+sound opens a window and plays the event sound; panel plays nothing', () => {
    pm.show(req(), 'panel+sound');
    pm.show(req({ event: 'went-ahead', askId: 'a2' }), 'panel');
    expect(open().map((w) => w.n.askId)).toEqual(['a1', 'a2']);
    expect(sounds).toEqual(['Sosumi']);
  });

  test('a blocked panel stays; a went-ahead panel closes by itself after 9 s', () => {
    pm.show(req(), 'panel+sound');
    pm.show(req({ event: 'went-ahead', askId: 'a2' }), 'panel');
    expect(opened.map((w) => w.closeMs)).toEqual([null, 9000]);
    vi.advanceTimersByTime(9000);
    expect(open().map((w) => w.n.askId)).toEqual(['a1']);
    vi.advanceTimersByTime(60_000);
    expect(open().map((w) => w.n.askId)).toEqual(['a1']);
  });

  test('the same Finished again while its panel is up opens no second panel and plays nothing more; other words or another session do', () => {
    const done = req({ event: 'turn-finished', askId: null, options: [], title: 'tmux-build', body: 'The mail watch is running again.' });
    pm.show(done, 'panel+sound');
    vi.advanceTimersByTime(3000);
    pm.show(done, 'panel+sound');
    pm.show({ ...done, event: 'info' }, 'panel+sound'); // the model typed it otherwise
    expect(open()).toHaveLength(1);
    expect(sounds).toEqual(['Glass']);
    pm.show({ ...done, body: 'Something else.' }, 'panel');
    pm.show({ ...done, sessionId: 's2' }, 'panel');
    expect(open()).toHaveLength(3);
    vi.advanceTimersByTime(15_000);
    expect(open()).toHaveLength(0);
    pm.show(done, 'panel'); // its panel closed: a later one shows
    expect(open()).toHaveLength(1);
  });

  test("a session's ask panel closes its Finished panel: the ask says the turn ended; another session's stays", () => {
    const done = req({ event: 'turn-finished', askId: null, options: [], body: 'Waiting on your OK to drop the table.' });
    pm.show(done, 'panel');
    pm.show({ ...done, sessionId: 's2' }, 'panel');
    pm.show(req({ event: 'blocked', askId: 'a9', body: 'Waiting on your OK to drop the table.' }), 'panel');
    expect(open().map((w) => [w.n.event, w.n.sessionId])).toEqual([['turn-finished', 's2'], ['blocked', 's1']]);
  });

  test('a held panel (Reply clicked) no longer closes by itself', () => {
    pm.show(req({ event: 'went-ahead' }), 'panel');
    pm.hold(opened[0].id);
    vi.advanceTimersByTime(20_000);
    expect(open()).toHaveLength(1);
  });

  test('panels stack bottom-right, newest on top (spec 6.9), and close up when one is dismissed', () => {
    pm.show(req(), 'panel');
    pm.show(req({ askId: 'a2' }), 'panel');
    const [a, b] = opened;
    pm.resize(a.id, 100);
    pm.resize(b.id, 80);
    expect(a.bounds).toEqual({ x: 984, y: 784, width: 440, height: 100 });
    expect(b.bounds).toEqual({ x: 984, y: 712, width: 440, height: 80 });
    pm.dismiss(a.id);
    expect(a.closed).toBe(true);
    expect(b.bounds).toEqual({ x: 984, y: 804, width: 440, height: 80 });
    expect(pm.get(b.id)).toEqual(req({ askId: 'a2' }));
    expect(pm.get(a.id)).toBeUndefined();
  });

  test('a new panel for the same ask replaces the old one: went-ahead, then blocked', () => {
    pm.show(req({ event: 'went-ahead' }), 'panel');
    pm.show(req(), 'panel+sound');
    expect(open().map((w) => w.n.event)).toEqual(['blocked']);
    vi.advanceTimersByTime(20_000);
    expect(open().map((w) => w.n.event)).toEqual(['blocked']);
  });

  test('sync closes panels whose ask was answered or closed elsewhere, except one being replied from', () => {
    pm.show(req(), 'panel+sound');
    pm.show(req({ askId: 'a2' }), 'panel+sound');
    pm.show(req({ askId: 'a3' }), 'panel+sound');
    pm.show(req({ event: 'machine', sessionId: null, askId: null }), 'panel');
    pm.hold(opened[2].id);
    pm.sync(new Set(['a2']));
    expect(open().map((w) => w.n.askId)).toEqual(['a2', 'a3', null]);
  });

  test("retitle gives the panel under that ref the model's title, and tells its page", () => {
    const sent: unknown[] = [];
    const sp = new PanelManager({
      open: () => ({ setBounds: () => {}, close: () => {}, send: (m) => sent.push(m), setVisible: () => {} }),
      workArea: () => AREA, play: () => {}, cursor: () => ({ x: -1, y: -1 })
    });
    sp.show(req({ ref: 'r1', heading: 'schema is waiting on you' }), 'panel');
    const [id] = (sp as unknown as { panels: { id: string }[] }).panels.map((p) => p.id);
    sp.resize(id, 120); // its page is ready
    sp.retitle({ ref: 'r1', heading: 'schema asks you to confirm the schema', subtitle: 'before it continues' });
    sp.retitle({ ref: 'nope', heading: 'x' });
    expect(sp.get(id)).toMatchObject({ heading: 'schema asks you to confirm the schema', subtitle: 'before it continues' });
    expect(sent).toEqual([{ heading: 'schema asks you to confirm the schema', subtitle: 'before it continues' }]);
  });

  test('a reminder for an ask whose blocked panel is still up adds nothing, so that panel stays', () => {
    pm.show(req(), 'panel+sound');
    pm.show(req({ event: 'reminder' }), 'panel');
    vi.advanceTimersByTime(20_000);
    expect(open().map((w) => w.n.event)).toEqual(['blocked']);
    expect(opened).toHaveLength(1);
  });
});

describe('deliveryFor', () => {
  const snap = (over: { muted?: boolean; soundsOn?: boolean; notify?: Partial<Snapshot['settings']['notify']> } = {}): Snapshot =>
    ({
      sessions: [{ id: 's1', name: 'schema', muted: over.muted ?? false }],
      settings: { ...DEFAULT_SETTINGS, notify: { ...DEFAULT_SETTINGS.notify, soundsOn: over.soundsOn ?? true, ...over.notify } }
    }) as unknown as Snapshot;
  const noon = new Date('2026-11-19T12:00:00');

  test('follows decide(): defaults, and a muted session is badge only', () => {
    expect(deliveryFor(req(), snap(), noon)).toBe('panel+sound');
    expect(deliveryFor(req({ event: 'info' }), snap(), noon)).toBe('badge');
    expect(deliveryFor(req(), snap({ muted: true }), noon)).toBe('badge');
  });

  test('sounds off (the menu bar switch) keeps the panel and drops the sound', () => {
    expect(deliveryFor(req(), snap({ soundsOn: false }), noon)).toBe('panel');
  });

  test("the session's name is the agent its rules follow, and its id the session a snooze names", () => {
    expect(deliveryFor(req({ event: 'update' }), snap({ notify: { agents: { schema: { update: 'off' } } } }), noon)).toBe('off');
    expect(decisionFor(req(), snap({ notify: { snoozes: [{ until: '2026-11-19T13:00:00', session: 's1' }] } }), noon)).toMatchObject({ delivery: 'badge', holdUntil: new Date('2026-11-19T13:00:00').getTime() });
  });
});

test('playSound runs afplay on the macOS system sound', () => {
  const runs: [string, string[]][] = [];
  playSound('Glass', (cmd, args) => runs.push([cmd, args]));
  expect(runs).toEqual([['afplay', ['/System/Library/Sounds/Glass.aiff']]]);
});
