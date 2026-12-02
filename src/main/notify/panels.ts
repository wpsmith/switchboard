import { randomUUID } from 'node:crypto';
import type { Delivery, Snapshot } from '../../shared/types';
import type { NotifyRequest } from '../core';
import type { PanelState } from '../../shared/ipc';
import { autoCloseMs, decide, soundFor } from './policy';

type Rect = { x: number; y: number; width: number; height: number };

export const PANEL_WIDTH = 440;
/** The panel body's padding (html.panel body in styles.css): transparent room around the card for its shadow. */
export const PANEL_INSET = 8;
const CARD_GAP = 8; // between the visible cards, as in macOS notification stacks
const START_HEIGHT = 140; // until the panel reports its own height
const POLL_MS = 100; // how often the cursor is checked while an auto-closing panel is up
const RETRY_MS = 1000; // a panel due to stack while the pointer is over it tries again this often
const MORE_START = 52; // the "+N more" row, until it reports its own height
/**
 * Rows in the stack, the "+N more" row included. Four one-line rows are about one full panel high, so the stack
 * never takes more of the screen than one more notification would; a fifth folds the oldest away.
 */
export const STACK_ROWS = 4;
/** The "+N more" row's panel id. */
export const MORE_ID = 'more';

/**
 * Where each panel goes, bottom-right of the work area, in screen coordinates measured from the top.
 * Index 0 is at the bottom; the rest stack upwards. Heights are whole windows, the card plus PANEL_INSET on
 * each side, so neighbouring windows overlap by their transparent insets and the cards sit CARD_GAP apart.
 */
export function stackPositions(
  heights: number[],
  workArea: { x: number; y: number; width: number; height: number },
  width = PANEL_WIDTH,
  margin = 16,
  gap = CARD_GAP - 2 * PANEL_INSET
): { x: number; y: number }[] {
  const x = workArea.x + workArea.width - width - margin;
  let bottom = workArea.y + workArea.height - margin;
  return heights.map((h) => {
    const y = bottom - h;
    bottom = y - gap;
    return { x, y };
  });
}

/**
 * Where each panel goes (spec 6.9, the stack): the stacked ones at the bottom, oldest lowest, then the rest in
 * arrival order above them, newest on top. Past STACK_ROWS stacked rows, the oldest fold into a "+N more" row at
 * the very bottom; their rect is null (hidden).
 */
export function arrange(
  panels: { stacked: boolean; height: number }[],
  moreHeight: number,
  workArea: Rect
): { rects: (Rect | null)[]; more: { count: number; rect: Rect } | null } {
  const idx = (stacked: boolean) => panels.flatMap((p, i) => (p.stacked === stacked ? [i] : []));
  const stacked = idx(true);
  const folded = stacked.length > STACK_ROWS ? stacked.length - (STACK_ROWS - 1) : 0;
  const order = [...stacked.slice(folded), ...idx(false)];
  const heights = order.map((i) => panels[i].height);
  const pos = stackPositions(folded ? [moreHeight, ...heights] : heights, workArea);
  const at = (k: number, height: number): Rect => ({ ...pos[k], width: PANEL_WIDTH, height });
  const rects: (Rect | null)[] = panels.map(() => null);
  order.forEach((i, k) => (rects[i] = at(folded ? k + 1 : k, panels[i].height)));
  return { rects, more: folded ? { count: folded, rect: at(0, moreHeight) } : null };
}

const inside = (c: { x: number; y: number }, r: Rect): boolean => c.x >= r.x && c.x < r.x + r.width && c.y >= r.y && c.y < r.y + r.height;

/** decide() for a request, with the session's mute from the Snapshot; sounds off keeps the panel, silently. */
export function deliveryFor(n: NotifyRequest, snap: Snapshot, now: Date): Delivery {
  const muted = snap.sessions.find((s) => s.id === n.sessionId)?.muted ?? false;
  const d = decide(n.event, { muted, settings: snap.settings, now });
  return d === 'panel+sound' && !snap.settings.notify.soundsOn ? 'panel' : d;
}

export interface PanelWindow {
  setBounds(b: Rect): void;
  close(): void;
  send(msg: PanelState): void;
  /** Hides a row folded into "+N more", or shows it again; never takes focus. */
  setVisible(on: boolean): void;
}

export interface PanelDeps {
  /** Creates the panel's window; closeMs is null when it stays until acted on. */
  open(id: string, n: NotifyRequest, closeMs: number | null): PanelWindow;
  /** The "+N more" row's window, id MORE_ID; its Open opens the app. */
  openMore(count: number): PanelWindow;
  workArea(): Rect;
  play(sound: string): void;
  /** The pointer, in screen coordinates; polled, since panels never take focus. */
  cursor(): { x: number; y: number };
}

interface Panel {
  id: string;
  n: NotifyRequest;
  closeMs: number | null;
  win: PanelWindow;
  height: number;
  held: boolean;
  timer?: NodeJS.Timeout;
  /** Countdown left when the timer was last (re)started, and when that was; paused while the pointer is over it. */
  left: number;
  since: number;
  paused: boolean;
  rect?: Rect;
  /** In the stack at the bottom (spec 6.9): moved there notify.stackAfterSec after it opened. */
  stacked: boolean;
  stackTimer?: NodeJS.Timeout;
  /** Its page has reported its height, so it hears what's sent to it. */
  ready: boolean;
  hidden: boolean;
}

/** The floating panels (spec 6.9). Oldest first, so the newest sits on top of the stack, as with notify.sh. */
export class PanelManager {
  private panels: Panel[] = [];
  private poll?: NodeJS.Timeout;
  private more?: { win: PanelWindow; height: number; count: number };

  constructor(private readonly deps: PanelDeps) {}

  /** stackAfterSec: notify.stackAfterSec, how long a panel that stays keeps its place before it moves into the stack. */
  show(n: NotifyRequest, delivery: Delivery, stackAfterSec = 60): void {
    if (delivery !== 'panel' && delivery !== 'panel+sound') return;
    const closeMs = autoCloseMs(n.event);
    const same = n.askId ? this.panels.filter((x) => x.n.askId === n.askId) : [];
    const stays = same.find((x) => x.closeMs === null);
    // Its panel that stays is still up; a reminder brings it back out of the stack.
    if (closeMs !== null && stays && !(n.event === 'reminder' && stays.stacked)) return;
    // Glass for events without a sound of their own that the user set to "panel and sound".
    if (delivery === 'panel+sound') this.deps.play(soundFor(n.event) ?? 'Glass');
    if (closeMs !== null && stays) return this.unstack(stays, stackAfterSec);
    for (const x of same) this.dismiss(x.id); // one panel per ask: the newest replaces it
    const id = randomUUID();
    const p: Panel = {
      id, n, closeMs, win: this.deps.open(id, n, closeMs), height: START_HEIGHT, held: false, left: closeMs ?? 0, since: 0, paused: false,
      stacked: false, ready: false, hidden: false
    };
    this.panels.push(p);
    if (closeMs !== null) this.start(p);
    else this.stackIn(p, stackAfterSec);
    this.layout();
  }

  dismiss(id: string): void {
    const i = this.panels.findIndex((p) => p.id === id);
    if (i < 0) return;
    const [p] = this.panels.splice(i, 1);
    clearTimeout(p.timer);
    clearTimeout(p.stackTimer);
    p.win.close();
    this.layout();
    this.watch();
  }

  get(id: string): NotifyRequest | undefined {
    return this.panels.find((p) => p.id === id)?.n;
  }

  /** Once the user starts answering on the panel: no auto-close, and sync leaves it to say what was sent. */
  hold(id: string): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p) return;
    clearTimeout(p.timer);
    p.held = true;
    this.watch();
  }

  /** Closes the panels of asks no longer open: answered in the app or the terminal, or marked handled. */
  sync(openAskIds: Set<string>): void {
    for (const p of this.panels.filter((x) => x.n.askId && !x.held && !openAskIds.has(x.n.askId))) this.dismiss(p.id);
  }

  /** The panel's content height, as its page measured it. */
  resize(id: string, height: number): void {
    const p = id === MORE_ID ? this.more : this.panels.find((x) => x.id === id);
    if (!p) return;
    if ('count' in p) p.win.send({ more: p.count }); // the "+N more" row, in case its count changed before its page listened
    else if (!p.ready) {
      p.ready = true;
      if (p.stacked) p.win.send('stacked');
    }
    if (p.height === height) return;
    p.height = height;
    this.layout();
  }

  /** Puts every panel in its place, on the work area in force now: also after a display change or a Dock move. */
  layout(): void {
    const { rects, more } = arrange(this.panels, this.more?.height ?? MORE_START, this.deps.workArea());
    this.panels.forEach((p, i) => {
      const r = rects[i];
      if (r) p.win.setBounds(r); // before it shows again, so it never flashes at its old place
      p.rect = r ?? undefined;
      if (p.hidden !== !r) p.win.setVisible(!(p.hidden = !r));
    });
    if (!more) {
      this.more?.win.close();
      this.more = undefined;
      return;
    }
    if (!this.more) this.more = { win: this.deps.openMore(more.count), height: MORE_START, count: more.count };
    else if (this.more.count !== more.count) this.more.win.send({ more: (this.more.count = more.count) });
    this.more.win.setBounds(more.rect);
  }

  private stackIn(p: Panel, sec: number): void {
    clearTimeout(p.stackTimer);
    p.stackTimer = setTimeout(() => this.stack(p), sec * 1000);
  }

  /** Into the stack, unless it's being answered or the pointer is over it (it would move from under a click). */
  private stack(p: Panel): void {
    if (!this.panels.includes(p) || p.held || p.stacked) return;
    if (p.rect && inside(this.deps.cursor(), p.rect)) {
      p.stackTimer = setTimeout(() => this.stack(p), RETRY_MS);
      return;
    }
    p.stacked = true;
    if (p.ready) p.win.send('stacked');
    this.layout();
  }

  /** Out of the stack, expanded, as the newest panel; it stacks again after another stackAfterSec. */
  private unstack(p: Panel, sec: number): void {
    p.stacked = false;
    p.win.send('unstacked');
    this.panels.splice(this.panels.indexOf(p), 1);
    this.panels.push(p);
    this.stackIn(p, sec);
    this.layout();
  }

  private start(p: Panel): void {
    p.since = Date.now();
    p.timer = setTimeout(() => this.dismiss(p.id), p.left);
    this.watch();
  }

  /** Polls the cursor only while a panel that closes by itself, and isn't held, is up. */
  private watch(): void {
    const counting = this.panels.some((p) => p.closeMs !== null && !p.held);
    if (counting && !this.poll) this.poll = setInterval(() => this.hover(), POLL_MS);
    if (!counting && this.poll) {
      clearInterval(this.poll);
      this.poll = undefined;
    }
  }

  /** Hover pauses (spec 6.9): over the panel, the countdown stops; off it, it resumes with what was left. */
  private hover(): void {
    const c = this.deps.cursor();
    for (const p of this.panels) {
      if (p.closeMs === null || p.held || !p.rect) continue;
      const over = inside(c, p.rect);
      if (over && !p.paused) {
        clearTimeout(p.timer);
        p.left -= Date.now() - p.since;
        p.paused = true;
        p.win.send('paused');
      } else if (!over && p.paused) {
        p.paused = false;
        p.win.send('resumed');
        this.start(p);
      }
    }
  }
}
