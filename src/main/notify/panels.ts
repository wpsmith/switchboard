import { randomUUID } from 'node:crypto';
import type { Delivery, Snapshot } from '../../shared/types';
import type { NotifyRequest, Retitle } from '../core';
import type { DeckView, PanelState } from '../../shared/ipc';
import { autoCloseMs, decision, soundFor, type Decision } from './policy';

type Rect = { x: number; y: number; width: number; height: number };

export const PANEL_WIDTH = 440;
/** The panel body's padding (html.panel body in styles.css): transparent room around the card for its shadow. */
export const PANEL_INSET = 8;
const CARD_GAP = 8; // between the visible cards, as in macOS notification stacks
const START_HEIGHT = 140; // until the panel reports its own height
const POLL_MS = 100; // how often the cursor is checked while an auto-closing panel is up
const RETRY_MS = 1000; // a panel due to stack, or a reminder's card due on top, while the pointer is on the deck tries again this often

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
 * Where each panel goes (spec 6.9, the deck), and what each stacked one's page shows around its card. Bottom to
 * top: the stacked panels, then the others in arrival order, newest on top. Two or more stacked make a deck: shut,
 * only the newest shows (its page draws the edges of the cards behind it, under its card), the rest are hidden
 * (a rect of null); open, they all show in a column, oldest lowest, and the newest has Show less above its card.
 */
export function arrange(
  panels: { stacked: boolean; height: number }[],
  workArea: Rect,
  open: boolean
): { rects: (Rect | null)[]; deck: DeckView[] } {
  const idx = (stacked: boolean) => panels.flatMap((p, i) => (p.stacked === stacked ? [i] : []));
  const stacked = idx(true);
  const deck = stacked.length >= 2;
  const top = stacked[stacked.length - 1];
  const shown = deck && !open ? [top] : stacked;
  const order = [...shown, ...idx(false)];
  const pos = stackPositions(order.map((i) => panels[i].height), workArea);
  const rects: (Rect | null)[] = panels.map(() => null);
  order.forEach((i, k) => (rects[i] = { ...pos[k], width: PANEL_WIDTH, height: panels[i].height }));
  const views = panels.map((p, i): DeckView => ({
    behind: deck && !open && i === top ? stacked.length - 1 : 0,
    less: deck && open && i === top,
    hidden: !rects[i]
  }));
  return { rects, deck: views };
}

const inside = (c: { x: number; y: number }, r: Rect): boolean => c.x >= r.x && c.x < r.x + r.width && c.y >= r.y && c.y < r.y + r.height;

/**
 * The rules' decision for a request (notification rules spec 4), with the session's mute and name (its agent) from
 * the Snapshot; sounds off keeps the panel, silently.
 */
export function decisionFor(n: NotifyRequest, snap: Snapshot, now: Date): Decision {
  const s = snap.sessions.find((x) => x.id === n.sessionId);
  const d = decision(n.event, { muted: s?.muted ?? false, settings: snap.settings, now, agent: s?.name, sessionId: n.sessionId });
  return d.delivery === 'panel+sound' && !snap.settings.notify.soundsOn ? { ...d, delivery: 'panel' } : d;
}

export const deliveryFor = (n: NotifyRequest, snap: Snapshot, now: Date): Delivery => decisionFor(n, snap, now).delivery;

export interface PanelWindow {
  setBounds(b: Rect): void;
  close(): void;
  send(msg: PanelState): void;
  /** Hides a card behind the deck's top card, or shows it again; never takes focus. */
  setVisible(on: boolean): void;
}

export interface PanelDeps {
  /** Creates the panel's window; closeMs is null when it stays until acted on. */
  open(id: string, n: NotifyRequest, closeMs: number | null): PanelWindow;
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
  /** The pause button is on: paused until it's pressed again, wherever the pointer is. */
  pinned: boolean;
  rect?: Rect;
  /** In the deck at the bottom (spec 6.9): moved there notify.stackAfterSec after it opened. */
  stacked: boolean;
  stackTimer?: NodeJS.Timeout;
  /** Its page has reported its height, so it hears what's sent to it. */
  ready: boolean;
  /** What its page was last told about the deck (or would be, once it's ready). */
  view: DeckView;
  /** A late title that came before its page listened. */
  retitled?: { heading: string; subtitle?: string };
}

const NO_DECK: DeckView = { behind: 0, less: false, hidden: false };
const same = (a: DeckView, b: DeckView): boolean => a.behind === b.behind && a.less === b.less && a.hidden === b.hidden;

/** The floating panels (spec 6.9). Oldest first, so the newest sits on top of the stack, as with notify.sh. */
export class PanelManager {
  private panels: Panel[] = [];
  private poll?: NodeJS.Timeout;
  /** The deck is open: every stacked card shows, in a column. */
  private open = false;

  constructor(private readonly deps: PanelDeps) {}

  /** stackAfterSec: notify.stackAfterSec, how long a panel that stays keeps its place before it moves into the stack. */
  show(n: NotifyRequest, delivery: Delivery, stackAfterSec = 60): void {
    if (delivery !== 'panel' && delivery !== 'panel+sound') return;
    // The same news again from the same session while its panel is up (a Finished raised twice): that panel is enough.
    if (!n.askId && n.sessionId && this.panels.some((x) => !x.n.askId && x.n.sessionId === n.sessionId && x.n.body === n.body)) return;
    // An agent's new ask says its turn ended on it: its Finished panel goes (Needs you or Asked covers it).
    // ponytail: by session, not by the ask's line, so a Finished of an earlier turn still up goes too; it's older news.
    if ((n.event === 'blocked' || n.event === 'went-ahead') && n.sessionId)
      for (const x of this.panels.filter((x) => x.n.event === 'turn-finished' && !x.n.askId && x.n.sessionId === n.sessionId)) this.dismiss(x.id);
    const closeMs = autoCloseMs(n.event);
    const same = n.askId ? this.panels.filter((x) => x.n.askId === n.askId) : [];
    const stays = same.find((x) => x.closeMs === null);
    // Its panel that stays is still up; a reminder brings it to the top of the deck.
    if (closeMs !== null && stays && !(n.event === 'reminder' && stays.stacked)) return;
    // Glass for events without a sound of their own that the user set to "panel and sound".
    if (delivery === 'panel+sound') this.deps.play(soundFor(n.event) ?? 'Glass');
    if (closeMs !== null && stays) return this.toTop(stays);
    for (const x of same) this.dismiss(x.id); // one panel per ask: the newest replaces it
    const id = randomUUID();
    const p: Panel = {
      id, n, closeMs, win: this.deps.open(id, n, closeMs), height: START_HEIGHT, held: false, left: closeMs ?? 0, since: 0, paused: false, pinned: false,
      stacked: false, ready: false, view: NO_DECK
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

  /** The model's title, late (notification rules spec 2): the panel under its ref, if it's still up, shows it in place. */
  retitle(r: Retitle): void {
    const p = this.panels.find((x) => x.n.ref === r.ref);
    if (!p) return;
    p.n = { ...p.n, heading: r.heading, ...(r.subtitle && { subtitle: r.subtitle }) };
    const msg = { heading: r.heading, ...(r.subtitle && { subtitle: r.subtitle }) };
    if (p.ready) p.win.send(msg);
    else p.retitled = msg;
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

  /**
   * The pause button (on a panel that closes by itself): on, its countdown stops until it's pressed again, as a held
   * panel's does; off, it runs on with what was left, once the pointer is off the panel (hover still pauses it).
   */
  pause(id: string, on: boolean): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p || p.closeMs === null || p.held || p.pinned === on) return;
    p.pinned = on;
    if (on) this.stop(p);
    else if (!(p.rect && inside(this.deps.cursor(), p.rect))) this.resume(p);
    this.watch();
  }

  /** Closes the panels of asks no longer open: answered in the app or the terminal, or marked handled. */
  sync(openAskIds: Set<string>): void {
    for (const p of this.panels.filter((x) => x.n.askId && !x.held && !openAskIds.has(x.n.askId))) this.dismiss(p.id);
  }

  /** The panel's content height, as its page measured it. */
  resize(id: string, height: number): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p) return;
    if (!p.ready) {
      p.ready = true;
      if (!same(p.view, NO_DECK)) p.win.send({ deck: p.view }); // told before its page listened
      if (p.retitled) p.win.send(p.retitled);
    }
    if (p.height === height) return;
    p.height = height;
    this.layout();
  }

  /**
   * Opens the deck into a column (a click on its top card, its edges or its "+N"), or shuts it (Show less). Shut,
   * a card in it that's being answered goes on top, so it never hides with a reply under way.
   */
  openDeck(open: boolean): void {
    if (this.open === open || this.panels.filter((p) => p.stacked).length < 2) return;
    if (!open) {
      const held = this.panels.filter((p) => p.stacked && p.held);
      this.panels = [...this.panels.filter((p) => !held.includes(p)), ...held];
    }
    this.open = open;
    this.layout();
  }

  /** Puts every panel in its place, on the work area in force now: also after a display change or a Dock move. */
  layout(): void {
    if (this.panels.filter((p) => p.stacked).length < 2) this.open = false; // a deck of one is just its card
    const { rects, deck } = arrange(this.panels, this.deps.workArea(), this.open);
    this.panels.forEach((p, i) => {
      const r = rects[i];
      if (r) p.win.setBounds(r); // before it shows again, so it never flashes at its old place
      p.rect = r ?? undefined;
      if (!same(p.view, deck[i])) {
        if (p.view.hidden !== deck[i].hidden) p.win.setVisible(!deck[i].hidden);
        p.view = deck[i];
        if (p.ready) p.win.send({ deck: p.view });
      }
    });
  }

  private stackIn(p: Panel, sec: number): void {
    clearTimeout(p.stackTimer);
    p.stackTimer = setTimeout(() => this.stack(p), sec * 1000);
  }

  /**
   * The deck is in use: the pointer is over it (a card there would change under a click) or one of its cards is
   * being answered. Nothing joins or reorders it until it isn't.
   */
  private deckBusy(): boolean {
    const c = this.deps.cursor();
    return this.panels.some((p) => p.stacked && (p.held || (p.rect && inside(c, p.rect))));
  }

  /** Into the deck, unless it's being answered, or the pointer is over it or the deck (it would move from under a click). */
  private stack(p: Panel): void {
    if (!this.panels.includes(p) || p.held || p.stacked) return;
    if ((p.rect && inside(this.deps.cursor(), p.rect)) || this.deckBusy()) {
      p.stackTimer = setTimeout(() => this.stack(p), RETRY_MS);
      return;
    }
    p.stacked = true;
    this.layout();
  }

  /** A reminder for a stacked ask: its card becomes the deck's top card, once the deck isn't in use. */
  private toTop(p: Panel): void {
    if (!this.panels.includes(p)) return;
    clearTimeout(p.stackTimer);
    if (this.deckBusy()) {
      p.stackTimer = setTimeout(() => this.toTop(p), RETRY_MS);
      return;
    }
    this.panels.splice(this.panels.indexOf(p), 1);
    this.panels.push(p);
    this.layout();
  }

  private start(p: Panel): void {
    p.since = Date.now();
    p.timer = setTimeout(() => this.dismiss(p.id), p.left);
    this.watch();
  }

  /** Polls the cursor only while a panel that closes by itself, and isn't held, is up. */
  private watch(): void {
    const counting = this.panels.some((p) => p.closeMs !== null && !p.held && !p.pinned);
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
      if (p.closeMs === null || p.held || p.pinned || !p.rect) continue;
      const over = inside(c, p.rect);
      if (over) this.stop(p);
      else this.resume(p);
    }
  }

  private stop(p: Panel): void {
    if (p.paused) return;
    clearTimeout(p.timer);
    p.left -= Date.now() - p.since;
    p.paused = true;
    p.win.send('paused');
  }

  private resume(p: Panel): void {
    if (!p.paused) return;
    p.paused = false;
    p.win.send('resumed');
    this.start(p);
  }
}
