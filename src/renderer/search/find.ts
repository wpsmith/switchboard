// Stub for Task 5: opening a search hit in the session view with find marks.
// This stub navigates to the session and flashes message hits.

import type { SearchHit, SearchGroup } from '../../shared/search.js';
import { navigate } from '../router.js';
import { flashMsg } from '../views/thread.js';

export function openHit(
  hit: SearchHit,
  group: SearchGroup,
  words: string[],
  from: 'overlay' | 'view' | 'sidebar' | 'quick'
): void {
  // Navigate to the session's thread tab
  navigate({ kind: 'session', id: group.sessionId, tab: 'thread' });

  // For message hits, flash the item
  if (hit.source === 'message' && hit.itemId) {
    flashMsg(hit.itemId);
  }

  // Task 5 will add the full find state with marks, transcript cards, and the find bar
}

export function findState(): null {
  // Task 5 will return the current find state (query words, hits, current hit, from)
  // Returns null for now
  return null;
}
