// Stub for Task 7: the Search view.
// This stub only sets the query in the state.

import { setQuery, setOrigin } from './state.js';

export function openSearchView(query?: string): void {
  // Set the query if provided
  if (query !== undefined) {
    setQuery(query);
  }

  // Set origin
  setOrigin('view');

  // Task 7 will add:
  // - Navigate to { kind: 'search' } route
  // - Render the full view with field, filters, results list and preview pane
  // - Preview selected match with getAround
  // - Open button that calls openHit
}
