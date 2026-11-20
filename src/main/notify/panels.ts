import { randomUUID } from 'node:crypto';
import type { Delivery, Snapshot } from '../../shared/types';
import type { NotifyRequest } from '../core';
import { autoCloseMs, decide, soundFor } from './policy';

type Rect = { x: number; y: number; width: number; height: number };

export const PANEL_WIDTH = 440;
const START_HEIGHT = 140; // until the panel reports its own height

/**
 * Where each panel goes, bottom-right of the work area, in screen coordinates measured from the top.
 * Index 0 is at the bottom; the rest stack upwards.
 */
export function stackPositions(
  heights: number[],
  workArea: { x: number; y: number; width: number; height: number },
  width = PANEL_WIDTH,
  margin = 16,
  gap = 8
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
}

export interface PanelDeps {
  /** Creates the panel's window; closeMs is null when it stays until acted on. */
  open(id: string, n: NotifyRequest, closeMs: number | null): PanelWindow;
  workArea(): Rect;
  play(sound: string): void;
}

interface Panel {
  id: string;
  n: NotifyRequest;
  closeMs: number | null;
  win: PanelWindow;
  height: number;
  held: boolean;
  timer?: NodeJS.Timeout;
}

/** The floating panels (spec 6.9). Oldest first, so the newest sits on top of the stack, as with notify.sh. */
export class PanelManager {
  private panels: Panel[] = [];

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
    const p: Panel = { id, n, closeMs, win: this.deps.open(id, n, closeMs), height: START_HEIGHT, held: false };
    if (closeMs !== null) p.timer = setTimeout(() => this.dismiss(id), closeMs);
    this.panels.push(p);
    this.layout();
  }

  dismiss(id: string): void {
    const i = this.panels.findIndex((p) => p.id === id);
    if (i < 0) return;
    const [p] = this.panels.splice(i, 1);
    clearTimeout(p.timer);
    p.win.close();
    this.layout();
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
    this.panels.forEach((p, i) => p.win.setBounds({ ...pos[i], width: PANEL_WIDTH, height: p.height }));
  }
}
