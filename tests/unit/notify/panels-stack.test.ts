// Floating panels (spec 6.9, the deck, 2026-12-02): a panel that stays moves into the deck at the bottom-right
// after notify.stackAfterSec. Two or more stacked make a deck, like macOS Notification Center's grouped stack:
// the newest card in full, the others hidden behind it (their edges peek out under it), opening into a column.
// MOCK: the panel window is a recording fake and the cursor is a fake point; the real BrowserWindow is
// exercised by tests/e2e/panels.spec.ts.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { arrange, PanelManager, type PanelWindow } from '../../../src/main/notify/panels';
import type { DeckView, PanelState } from '../../../src/shared/ipc';
import type { NotifyRequest } from '../../../src/main/core';

const AREA = { x: 0, y: 0, width: 1440, height: 900 };
const BOTTOM = 884; // AREA's bottom less the 16 px margin
const STEP = -8; // neighbouring windows overlap by their insets, leaving the cards 8 px apart
const X = 1440 - 440 - 16;
const NONE: DeckView = { behind: 0, less: false, hidden: false };

describe('arrange: where each panel goes', () => {
  const p = (stacked: boolean, height = 140) => ({ stacked, height });

  test('no deck: the panels sit as they always have, oldest at the bottom', () => {
    const { rects, deck } = arrange([p(false, 100), p(false, 80)], AREA, false);
    expect(rects.map((r) => r && r.y)).toEqual([BOTTOM - 100, BOTTOM - 100 - STEP - 80]);
    expect(deck).toEqual([NONE, NONE]);
  });

  test('one stacked panel is just its card, at the bottom, under the newer ones', () => {
    const { rects, deck } = arrange([p(false, 120), p(true, 140)], AREA, false);
    expect(rects[1]).toEqual({ x: X, y: BOTTOM - 140, width: 440, height: 140 });
    expect(rects[0]!.y).toBe(BOTTOM - 140 - STEP - 120);
    expect(deck).toEqual([NONE, NONE]);
  });

  test('shut, the deck shows only its newest card, with the rest behind it; newer panels sit above it', () => {
    // arrival order: stacked A, fresh B, stacked C, stacked D
    const { rects, deck } = arrange([p(true), p(false, 120), p(true), p(true, 158)], AREA, false);
    expect(rects[0]).toBeNull();
    expect(rects[2]).toBeNull();
    expect(rects[3]).toEqual({ x: X, y: BOTTOM - 158, width: 440, height: 158 }); // D, the top card, its edges below its card
    expect(rects[1]!.y).toBe(BOTTOM - 158 - STEP - 120); // B, above the deck
    expect(deck).toEqual([
      { behind: 0, less: false, hidden: true },
      NONE,
      { behind: 0, less: false, hidden: true },
      { behind: 2, less: false, hidden: false }
    ]);
  });

  test('open, every stacked card shows in a column, newest on top with Show less above it', () => {
    const { rects, deck } = arrange([p(true, 100), p(true, 110), p(false, 120), p(true, 150)], AREA, true);
    expect(rects[0]!.y).toBe(BOTTOM - 100);
    expect(rects[1]!.y).toBe(BOTTOM - 100 - STEP - 110);
    expect(rects[3]!.y).toBe(BOTTOM - 100 - STEP - 110 - STEP - 150);
    expect(rects[2]!.y).toBe(rects[3]!.y - STEP - 120); // the fresh panel, above the column
    expect(deck.map((d) => d.less)).toEqual([false, false, false, true]);
    expect(deck.every((d) => !d.hidden && d.behind === 0)).toBe(true);
  });

  test('a deck of one is never open', () => {
    const { deck } = arrange([p(true)], AREA, true);
    expect(deck).toEqual([NONE]);
  });

  test('the deck follows a work area that does not start at 0,0', () => {
    const { rects } = arrange([p(true, 50), p(true, 60)], { x: 1440, y: 25, width: 800, height: 600 }, false);
    expect(rects[1]).toEqual({ x: 1440 + 800 - 440 - 16, y: 25 + 600 - 16 - 60, width: 440, height: 60 });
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

describe('PanelManager: the deck', () => {
  type W = { id: string; bounds: { x: number; y: number; width: number; height: number } | null; closed: boolean; sent: PanelState[]; visible: boolean };
  let wins: W[];
  let sounds: string[];
  let pointer: { x: number; y: number };
  let area: typeof AREA;
  let pm: PanelManager;

  const fake = (id: string): PanelWindow => {
    const w: W = { id, bounds: null, closed: false, sent: [], visible: true };
    wins.push(w);
    return { setBounds: (b) => (w.bounds = b), close: () => (w.closed = true), send: (m) => w.sent.push(m), setVisible: (v) => (w.visible = v) };
  };
  /** What the page was last told about the deck. */
  const view = (w: W): DeckView => {
    const d = w.sent.filter((m): m is { deck: DeckView } => typeof m === 'object' && 'deck' in m).at(-1);
    return d?.deck ?? NONE;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    wins = [];
    sounds = [];
    pointer = { x: 0, y: 0 };
    area = AREA;
    pm = new PanelManager({ open: (id) => fake(id), workArea: () => area, play: (s) => sounds.push(s), cursor: () => pointer });
  });
  afterEach(() => vi.useRealTimers());

  /** The page has loaded and measured itself. */
  const loaded = (w: W, h = 140) => pm.resize(w.id, h);
  /** n blocked panels, a second apart, each loaded; then all of them stacked. */
  const deckOf = (n: number) => {
    for (let i = 0; i < n; i++) {
      pm.show(req({ askId: `a${i}`, title: `agent-${i}` }), 'panel', 60);
      loaded(wins[i]);
      vi.advanceTimersByTime(1000);
    }
    vi.advanceTimersByTime(60_000);
  };

  test('a blocked panel keeps its place for the first minute, then moves to the bottom', () => {
    pm.show(req(), 'panel', 60);
    pm.show(req({ askId: 'a2', event: 'went-ahead' }), 'panel', 60); // above it, closing by itself
    const [w] = wins;
    loaded(w);
    loaded(wins[1]);
    const first = w.bounds;
    vi.advanceTimersByTime(8_999);
    expect(w.bounds).toEqual(first);
    vi.advanceTimersByTime(51_000); // the went-ahead one closed at 9 s; at 60 s, the blocked one is in the deck
    expect(w.bounds).toEqual({ x: X, y: BOTTOM - 140, width: 440, height: 140 });
    expect(view(w)).toEqual(NONE); // a deck of one is just its card
  });

  test('notify.stackAfterSec: 0 stacks at once', () => {
    pm.show(req(), 'panel', 0);
    pm.show(req({ askId: 'a2' }), 'panel', 0);
    wins.forEach((w) => loaded(w));
    vi.advanceTimersByTime(0);
    expect(wins.map((w) => w.visible)).toEqual([false, true]);
  });

  test('the second stacked panel makes a deck: it is the top card, one card behind it, the first hidden', () => {
    deckOf(2);
    expect(wins.map((w) => w.visible)).toEqual([false, true]);
    expect(view(wins[1])).toEqual({ behind: 1, less: false, hidden: false });
    expect(view(wins[0])).toEqual({ behind: 0, less: false, hidden: true });
    loaded(wins[1], 149); // its page added the peeking edge under its card
    expect(wins[1].bounds).toEqual({ x: X, y: BOTTOM - 149, width: 440, height: 149 });
  });

  test('a deck of five: the newest on top, four behind', () => {
    deckOf(5);
    expect(wins.map((w) => w.visible)).toEqual([false, false, false, false, true]);
    expect(view(wins[4]).behind).toBe(4);
  });

  test('the page hears the deck only once it has loaded', () => {
    pm.show(req(), 'panel', 0);
    pm.show(req({ askId: 'a2' }), 'panel', 0);
    vi.advanceTimersByTime(0);
    expect(wins[1].sent).toEqual([]); // not listening yet
    loaded(wins[1]);
    expect(view(wins[1]).behind).toBe(1);
  });

  test('opening the deck shows every card in a column, newest on top with Show less; Show less shuts it', () => {
    deckOf(3);
    wins.forEach((w) => loaded(w));
    pm.openDeck(true);
    expect(wins.map((w) => w.visible)).toEqual([true, true, true]);
    expect(wins.map((w) => view(w))).toEqual([NONE, NONE, { behind: 0, less: true, hidden: false }]);
    expect(wins.map((w) => w.bounds!.y)).toEqual([BOTTOM - 140, BOTTOM - 280 - STEP, BOTTOM - 420 - 2 * STEP]);
    pm.openDeck(false);
    expect(wins.map((w) => w.visible)).toEqual([false, false, true]);
    expect(view(wins[2])).toEqual({ behind: 2, less: false, hidden: false });
    expect(wins[2].bounds!.y).toBe(BOTTOM - 140);
  });

  test('dismissing the top card brings the next one forward; the last one left is just its card', () => {
    deckOf(3);
    pm.dismiss(wins[2].id);
    expect(wins[1].visible).toBe(true);
    expect(view(wins[1])).toEqual({ behind: 1, less: false, hidden: false });
    expect(wins[1].bounds!.y).toBe(BOTTOM - 140);
    pm.dismiss(wins[1].id);
    expect(wins[0].visible).toBe(true);
    expect(view(wins[0])).toEqual(NONE);
  });

  test('an open deck shuts by itself once one card is left', () => {
    deckOf(2);
    pm.openDeck(true);
    pm.dismiss(wins[1].id);
    expect(view(wins[0])).toEqual(NONE);
    pm.show(req({ askId: 'a9' }), 'panel', 0);
    loaded(wins[2]);
    vi.advanceTimersByTime(0);
    expect(wins.map((w) => w.visible)).toEqual([false, true, true]); // a new deck starts shut
  });

  test('a reminder for a stacked ask brings its card to the top of the deck, with its sound', () => {
    deckOf(3);
    pm.show(req({ event: 'reminder', askId: 'a0' }), 'panel+sound', 60);
    expect(wins).toHaveLength(3); // no second panel for the ask
    expect(sounds).toEqual(['Glass']);
    expect(wins.map((w) => w.visible)).toEqual([true, false, false]);
    expect(view(wins[0])).toEqual({ behind: 2, less: false, hidden: false });
    expect(wins[0].bounds!.y).toBe(BOTTOM - 140);
  });

  test('a reminder while the pointer is on the deck waits until it leaves', () => {
    deckOf(2);
    pointer = { x: 1000, y: 800 };
    pm.show(req({ event: 'reminder', askId: 'a0' }), 'panel+sound', 60);
    expect(sounds).toEqual(['Glass']);
    expect(wins.map((w) => w.visible)).toEqual([false, true]);
    pointer = { x: 0, y: 0 };
    vi.advanceTimersByTime(1000);
    expect(wins.map((w) => w.visible)).toEqual([true, false]);
  });

  test('a reminder for an ask whose panel has not stacked yet changes nothing, as before', () => {
    pm.show(req(), 'panel', 60);
    loaded(wins[0]);
    pm.show(req({ event: 'reminder' }), 'panel+sound', 60);
    expect(wins).toHaveLength(1);
    expect(sounds).toEqual([]);
  });

  test('a panel being answered (held) never stacks', () => {
    pm.show(req(), 'panel', 60);
    loaded(wins[0]);
    const first = wins[0].bounds;
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    loaded(wins[1]);
    vi.advanceTimersByTime(59_900);
    pm.hold(wins[1].id); // Reply, right at the mark
    vi.advanceTimersByTime(10_000);
    expect(wins.map((w) => w.visible)).toEqual([true, true]);
    expect(view(wins[1])).toEqual(NONE);
    expect(wins[0].bounds).toEqual(first);
  });

  test('it never moves from under the pointer: a panel waits while the pointer is over it, or over the deck', () => {
    deckOf(2);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    loaded(wins[2]);
    const at = wins[2].bounds!;
    pointer = { x: at.x + 20, y: at.y + 20 }; // over the new panel
    vi.advanceTimersByTime(65_000);
    expect(wins[2].bounds).toEqual(at);
    pointer = { x: 1000, y: BOTTOM - 20 }; // over the deck, about to click its top card
    vi.advanceTimersByTime(5000);
    expect(wins[2].bounds).toEqual(at);
    expect(wins[1].visible).toBe(true);
    pointer = { x: 0, y: 0 };
    vi.advanceTimersByTime(1000);
    expect(wins.map((w) => w.visible)).toEqual([false, false, true]);
    expect(view(wins[2]).behind).toBe(2);
  });

  test('nothing joins the deck while one of its cards is being answered', () => {
    deckOf(2);
    pm.hold(wins[1].id);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    loaded(wins[2]);
    vi.advanceTimersByTime(70_000);
    expect(wins.map((w) => w.visible)).toEqual([false, true, true]);
    expect(view(wins[2])).toEqual(NONE);
  });

  test('shutting the deck while a card in it is being answered puts that card on top', () => {
    deckOf(3);
    pm.openDeck(true);
    pm.hold(wins[0].id); // Reply on the oldest card in the column
    pm.openDeck(false);
    expect(wins.map((w) => w.visible)).toEqual([true, false, false]);
    expect(view(wins[0]).behind).toBe(2);
  });

  test('relayout keeps the deck on a changed work area', () => {
    deckOf(2);
    area = { x: 0, y: 0, width: 1280, height: 800 }; // the display went, or the Dock moved
    pm.layout();
    expect(wins[1].bounds).toEqual({ x: 1280 - 440 - 16, y: 800 - 16 - 140, width: 440, height: 140 });
  });

  test('a dismissed panel never stacks', () => {
    pm.show(req(), 'panel', 60);
    pm.show(req({ askId: 'a2' }), 'panel', 60);
    wins.forEach((w) => loaded(w));
    pm.dismiss(wins[0].id);
    vi.advanceTimersByTime(60_000);
    expect(wins[0].sent).toEqual([]);
    expect(view(wins[1])).toEqual(NONE);
  });
});
