import { beforeAll, describe, expect, test } from 'vitest';
import type { Machine, Session, Snapshot } from '../../../src/shared/types';

// router.ts listens on window and document at import; these stubs are all it touches before mount().
const on = () => {};
Object.assign(globalThis, { window: { addEventListener: on }, document: { addEventListener: on, hasFocus: () => false } });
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
