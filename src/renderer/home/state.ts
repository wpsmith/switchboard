// The home pane's renderer state (home feed spec 5.1): which view shows, the fetched feed, and what one visit
// to the pane has opened, held or typed. Leaving the pane and coming back starts a new visit.
import { DEFAULT_SETTINGS } from '../../shared/defaults';
import type { FeedEntry, Settings } from '../../shared/types';

export type Mode = 'home' | 'overview' | 'focus';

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

export function resetVisit(): void {
  home.visit.clear();
  home.held.clear();
  home.openReply.clear();
  home.later.clear();
  home.filter = null;
  home.banner = null;
  home.focusId = null;
}
