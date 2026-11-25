// openHit (search spec 5.6) when a guard keeps the main pane where it is (unsaved Claude settings): the find state and
// the thread's flash target must not wait for that session's next open.
import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { SearchGroup, SearchHit } from '../../../src/shared/search';

// router.ts and find.ts listen on window and document at import; these stubs are all they touch.
// MOCK: window.inbox.setViewing stands in for the IPC to Core. The thread view, the Search view and the sidebar field
// draw into the real DOM, so find.ts's imports of them are stubs; flashAt records its targets.
const on = () => {};
Object.assign(globalThis, { window: { addEventListener: on, inbox: { setViewing: async () => {} } }, document: { addEventListener: on, hasFocus: () => true, visibilityState: 'visible' } });
const flashAt = vi.fn();
vi.mock('../../../src/renderer/views/thread', () => ({ flashAt }));
vi.mock('../../../src/renderer/search/view', () => ({ openSearchView: () => {} }));
vi.mock('../../../src/renderer/search/sidebar-field', () => ({ endSideSearch: () => {} }));

let router: typeof import('../../../src/renderer/router');
let find: typeof import('../../../src/renderer/search/find');
beforeAll(async () => {
  router = await import('../../../src/renderer/router');
  find = await import('../../../src/renderer/search/find');
});

const hit: SearchHit = { key: 'm1', itemId: 'm1', sessionId: 'api-7a', machine: 'local', source: 'message', role: 'claude', ts: 1, score: 3, snippet: { text: 'migration', ranges: [[0, 9]], before: false, after: false } };
const group: SearchGroup = { sessionId: 'api-7a', machine: 'local', removed: false, best: 3, latest: 1, hits: [hit] };

describe('openHit', () => {
  test('a guard that keeps the view: no find state or flash is left for the session\'s next open', () => {
    router.navigate({ kind: 'saved' });
    router.guardLeave(() => false);
    find.openHit(hit, group, ['migration'], 'overlay');
    router.guardLeave(null);
    expect(router.mainView()).toEqual({ kind: 'saved' });
    router.navigate({ kind: 'session', id: 'api-7a', tab: 'thread' }); // later, from the sidebar
    expect(find.findState()).toBeNull();
    expect(flashAt).toHaveBeenLastCalledWith(null);
  });

  test('an open that happens keeps both', () => {
    flashAt.mockClear();
    find.openHit(hit, group, ['migration'], 'overlay');
    expect(find.findState()).toMatchObject({ sessionId: 'api-7a', words: ['migration'] });
    expect(flashAt.mock.calls.map((c) => c[0])).toEqual([{ sessionId: 'api-7a', id: 'm1', ts: 1, el: 'msg-m1' }]);
  });
});
