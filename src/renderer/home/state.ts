// The home pane's renderer state (home feed spec 5.1): which view shows, the fetched feed, and what one visit
// to the pane has opened, held or typed. Leaving the pane and coming back starts a new visit.
import { DEFAULT_SETTINGS } from '../../shared/defaults';
import { STILL_WAITING } from '../../shared/outcome';
import type { Ask, FeedEntry, Settings } from '../../shared/types';
import { hhmm } from '../format';
import { refresh } from '../router';

export type Mode = 'home' | 'overview' | 'focus' | 'cafe';

export const home = {
  mode: 'overview' as Mode,
  /** The last of Home or Overview: where the title goes back to. */
  lastFeedMode: 'overview' as 'home' | 'overview',
  entries: [] as FeedEntry[],
  fetchedSince: 0,
  /** Per visit: each answered or handled ask's receipt line, by ask id (groupFeed's done rows). */
  visit: new Map<string, string>(),
  /** Per visit: why a send was held, by ask id; the card and its draft stay. */
  held: new Map<string, string>(),
  /** Per visit: keys pressed but the prompt is still on screen, by ask id; the card stays with Try again. */
  waiting: new Map<string, { text: string; option: number }>(),
  openReply: new Set<string>(),
  openLong: new Set<string>(),
  openFolds: new Set<string>(),
  filter: null as null | 'running' | 'finished' | 'machines',
  focusId: null as string | null,
  later: new Set<string>(),
  banner: null as string | null,
  slide: false
};

/** `settings.home` with missing fields filled in: old fixtures and databases have no `home`. */
export const homePrefs = (s: Settings): Settings['home'] => ({ ...DEFAULT_SETTINGS.home, ...s.home });

/** True when the Café flag is on. */
export const cafeOn = (s: Settings): boolean => s.beta?.cafe === true;

export function resetVisit(): void {
  home.visit.clear();
  home.held.clear();
  home.waiting.clear();
  home.openReply.clear();
  home.later.clear();
  home.filter = null;
  home.banner = null;
  home.focusId = null;
}

/** Asks being answered right now: they stay cards (with their drafts) until the answer comes back. */
export const pending = new Set<string>();

/**
 * Answers `ask` from a card: an option through asks.answerOption (key presses for menus, typed for text
 * asks), or typed text with send. Sent: the receipt shows in place. Held: the card and its draft stay.
 */
export async function answer(ask: Ask, how: { option: number } | { text: string }): Promise<void> {
  if (pending.has(ask.id)) return; // Enter twice must not type twice
  pending.add(ask.id);
  let held: string | null;
  let receipt = '';
  try {
    if ('option' in how) {
      const r = await window.inbox.executeCommand('asks.answerOption', { askId: ask.id, index: how.option });
      [held, receipt] = r.ok ? [null, String(r.value)] : [r.error, ''];
    } else {
      // agent.send has no askId, so a reply goes the way the thread's composer sends one.
      const r = await window.inbox.send(ask.sessionId!, how.text, ask.id);
      // Waiting to be resent (send.autoResend): it left the card, and the thread's composer shows how it goes.
      [held, receipt] = r.ok ? [null, r.receipt] : r.resend ? [null, r.detail] : [r.detail, ''];
    }
  } catch (err) {
    held = String(err);
  }
  pending.delete(ask.id);
  home.waiting.delete(ask.id);
  if (held === null && 'option' in how && receipt.startsWith(STILL_WAITING)) {
    home.waiting.set(ask.id, { text: receipt, option: how.option });
    home.held.delete(ask.id);
  } else if (held === null) {
    home.visit.set(ask.id, receipt);
    home.held.delete(ask.id);
    home.openReply.delete(ask.id);
  } else home.held.set(ask.id, held);
  refresh();
}

/** Mark handled: nothing is sent; the card says so in place. */
export async function handle(askId: string): Promise<void> {
  home.visit.set(askId, `Marked handled at ${hhmm(Date.now())}. Nothing was sent.`); // before the Snapshot closing it
  home.held.delete(askId);
  home.openReply.delete(askId);
  refresh();
  const r = await window.inbox.executeCommand('asks.markHandled', { askId }).catch((err: unknown) => ({ ok: false as const, error: String(err) }));
  if (!r.ok) {
    home.visit.delete(askId);
    home.held.set(askId, r.error);
    refresh();
  }
}
