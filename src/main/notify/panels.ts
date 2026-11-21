import { randomUUID } from 'node:crypto';
import type { Delivery, Snapshot } from '../../shared/types';
import type { NotifyRequest } from '../core';
import { autoCloseMs, decide, soundFor } from './policy';

type Rect = { x: number; y: number; width: number; height: number };

export const PANEL_WIDTH = 440;
/** The panel body's padding (html.panel body in styles.css): transparent room around the card for its shadow. */
export const PANEL_INSET = 8;
const CARD_GAP = 8; // between the visible cards, as in macOS notification stacks
const START_HEIGHT = 140; // until the panel reports its own height
const POLL_MS = 100; // how often the cursor is checked while an auto-closing panel is up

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

/** decide() for a request, with the session's mute from the Snapshot; sounds off keeps the panel, silently. */
export function deliveryFor(n: NotifyRequest, snap: Snapshot, now: Date): Delivery {
  const muted = snap.sessions.find((s) => s.id === n.sessionId)?.muted ?? false;
  const d = decide(n.event, { muted, settings: snap.settings, now });
  return d === 'panel+sound' && !snap.settings.notify.soundsOn ? 'panel' : d;
}

export interface PanelWindow {
  setBounds(b: Rect): void;
  close(): void;
  /** Tells the panel's page to stop or restart its countdown bar. */
  send(msg: 'paused' | 'resumed'): void;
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
  rect?: Rect;
}

/** The floating panels (spec 6.9). Oldest first, so the newest sits on top of the stack, as with notify.sh. */
export class PanelManager {
  private panels: Panel[] = [];
  private poll?: NodeJS.Timeout;

  constructor(private readonly deps: PanelDeps) {}

  show(n: NotifyRequest, delivery: Delivery): void {
    if (delivery !== 'panel' && delivery !== 'panel+sound') return;
    const closeMs = autoCloseMs(n.event);
    const same = n.askId ? this.panels.filter((x) => x.n.askId === n.askId) : [];
    if (closeMs !== null && same.some((x) => x.closeMs === null)) return; // its panel that stays is still up
    // Glass for events without a sound of their own that the user set to "panel and sound".
    if (delivery === 'panel+sound') this.deps.play(soundFor(n.event) ?? 'Glass');
    for (const x of same) this.dismiss(x.id); // one panel per ask: the newest replaces it
    const id = randomUUID();
    const p: Panel = { id, n, closeMs, win: this.deps.open(id, n, closeMs), height: START_HEIGHT, held: false, left: closeMs ?? 0, since: 0, paused: false };
    this.panels.push(p);
    if (closeMs !== null) this.start(p);
    this.layout();
  }

  dismiss(id: string): void {
    const i = this.panels.findIndex((p) => p.id === id);
    if (i < 0) return;
    const [p] = this.panels.splice(i, 1);
    clearTimeout(p.timer);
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
    const p = this.panels.find((x) => x.id === id);
    if (!p || p.height === height) return;
    p.height = height;
    this.layout();
  }

  private layout(): void {
    const pos = stackPositions(this.panels.map((p) => p.height), this.deps.workArea());
    this.panels.forEach((p, i) => p.win.setBounds((p.rect = { ...pos[i], width: PANEL_WIDTH, height: p.height })));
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
      const r = p.rect;
      const over = c.x >= r.x && c.x < r.x + r.width && c.y >= r.y && c.y < r.y + r.height;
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
