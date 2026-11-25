import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { Machine, Session, Snapshot } from '../../../src/shared/types';

// router.ts listens on window and document at import; these stubs are all it touches before mount().
// MOCK: window.inbox.setViewing stands in for the IPC to Core; the window is focused and visible.
const on = () => {};
const setViewing = vi.fn(async () => {});
Object.assign(globalThis, { window: { addEventListener: on, inbox: { setViewing } }, document: { addEventListener: on, hasFocus: () => true, visibilityState: 'visible' } });
let router: typeof import('../../../src/renderer/router');
beforeAll(async () => { router = await import('../../../src/renderer/router'); });

const session = (over: Partial<Session> = {}): Session => ({
  id: 'api-7a', machine: 'local', name: 'api-7a', cwd: '/Users/me/Projects/demo/api', transcriptPath: '/Users/me/.claude/projects/demo/api.jsonl',
  pid: null, status: 'idle', target: { kind: 'tmux', pane: '%1', label: 'api:0' } as Session['target'], muted: false, lastActivity: 0, ...over
});
const machine = (id: string, label: string, state: Machine['state']): Machine => ({ id, label, state, since: 0 } as Machine);

describe('cantReply', () => {
  test('null when the machine is connected and there is a pane; the reason otherwise', () => {
    router.setSnapshot({ machines: [machine('local', 'This Mac', 'connected'), machine('build-box', 'build-box', 'signed-out')] } as unknown as Snapshot);
    expect(router.cantReply(session())).toBeNull();
    expect(router.cantReply(session({ target: { kind: 'none' } }))).toBe('Not in tmux or herdr');
    expect(router.cantReply(session({ machine: 'build-box' }))).toBe('build-box is signed out');
    expect(router.cantReply(session({ machine: 'gpu-box' }))).toBe('gpu-box is unreachable');
  });
});

describe('guardLeave', () => {
  test('navigate asks the guard first, and stays put when it says no', () => {
    // tellViewing calls setViewing; no snapshot is needed to move between views.
    Object.assign(globalThis.document, { visibilityState: 'visible' });
    router.navigate({ kind: 'saved' });
    const asked: string[] = [];
    let allow = false;
    router.guardLeave((next) => {
      asked.push(next.kind);
      return allow;
    });
    router.navigate({ kind: 'new' });
    expect(router.currentView()).toEqual({ kind: 'saved' });
    allow = true;
    router.navigate({ kind: 'new' });
    expect(router.currentView()).toEqual({ kind: 'new' });
    expect(asked).toEqual(['new', 'new']);
    router.guardLeave(null);
    router.navigate({ kind: 'saved' });
    expect(asked).toHaveLength(2);
    expect(router.currentView()).toEqual({ kind: 'saved' });
  });
});

describe('the search preview and seen state (ruling R1)', () => {
  const told = () => setViewing.mock.calls.map((c) => (c as unknown[])[0]);

  test('opening a session tells Core it is on screen; a preview does not, until it is opened', () => {
    setViewing.mockClear();
    router.navigate({ kind: 'session', id: 'api-7a', tab: 'thread' }); // openHit(…, 'overlay' | 'view' | 'quick')
    expect(told()).toEqual(['api-7a']);

    router.navigate({ kind: 'session', id: 'docs-91', tab: 'thread' }, false, true); // openHit(…, 'sidebar')
    expect(router.previewing()).toBe('docs-91');
    expect(told()).toEqual(['api-7a', null]); // nothing on screen counts as viewed

    router.endPreview(); // commitPreview(): Enter, or a click into the thread
    expect(router.previewing()).toBeNull();
    expect(told()).toEqual(['api-7a', null, 'docs-91']);
  });

  test('moving on from a preview ends it', () => {
    router.navigate({ kind: 'session', id: 'docs-91', tab: 'thread' }, false, true);
    setViewing.mockClear();
    router.navigate({ kind: 'session', id: 'eval-12', tab: 'thread' });
    expect(router.previewing()).toBeNull();
    expect(told()).toEqual(['eval-12']);
  });
});
