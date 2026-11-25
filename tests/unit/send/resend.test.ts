// The resend state machine (send.autoResend): which holds wait, how many tries, order, cancelling, never twice.
// MOCK: `attempt` is a scripted stand-in for Core typing into the pane (the Sender's own checks have their tests).
import { describe, expect, test } from 'vitest';
import { Resends, retryable } from '../../../src/main/send/resend';
import type { Resend, SendResult } from '../../../src/shared/types';

const MENU: SendResult = { ok: false, held: 'menu-showing', detail: 'Claude is showing a menu' };
const NOT_READY: SendResult = { ok: false, held: 'not-ready', detail: "Claude's input box isn't showing" };
const SENT: SendResult = { ok: true, receipt: 'Typed into tmux pane x at 09:18' };

function setup(results: (SendResult | null)[] = []) {
  let clock = 0;
  const tried: string[] = [], gaveUp: Resend[] = [];
  let changes = 0;
  const r = new Resends({
    attempt: async (p) => {
      tried.push(p.text);
      return results.length ? results.shift()! : SENT;
    },
    gaveUp: (p) => gaveUp.push(p),
    changed: () => changes++,
    now: () => clock
  });
  return { r, tried, gaveUp, changes: () => changes, tick: (ms: number) => (clock += ms) };
}

describe('retryable', () => {
  test('a menu or an input box not showing yet, nothing typed: retryable', () => {
    expect(retryable(MENU)).toBe(true);
    expect(retryable(NOT_READY)).toBe(true);
  });

  test.each(['wrong-process', 'pane-gone', 'read-only', 'machine-offline', 'error'] as const)('%s: not retryable', (held) => {
    expect(retryable({ ok: false, held, detail: 'x' })).toBe(false);
  });

  test('sent: nothing to retry', () => expect(retryable(SENT)).toBe(false));
});

describe('Resends', () => {
  test('a retryable hold waits, says so, and goes when the box is back', async () => {
    const { r, tried } = setup();
    const out = r.hold('s1', 'hello', undefined, NOT_READY, 1);
    expect(out).toMatchObject({ ok: false, held: 'not-ready', detail: "Not sent yet — will resend when Claude's input box is back (1 of 1)" });
    const id = (out as { resend: string }).resend;
    expect(r.all()).toEqual([{ id, sessionId: 's1', text: 'hello', tries: 0, of: 1, state: 'waiting', detail: "Claude's input box isn't showing" }]);
    await r.ready('s1');
    expect(tried).toEqual(['hello']);
    expect(r.all()).toEqual([]);
  });

  test('a hold that is not retryable, or a send that went, is given back as it is', () => {
    const { r } = setup();
    const gone: SendResult = { ok: false, held: 'pane-gone', detail: 'tmux pane x is gone' };
    expect(r.hold('s1', 'a', undefined, gone, 3)).toBe(gone);
    expect(r.hold('s1', 'a', undefined, SENT, 3)).toBe(SENT);
    expect(r.all()).toEqual([]);
  });

  test('the count comes from the setting: held on every resend, it gives up after that many', async () => {
    const { r, tried, gaveUp, tick } = setup([MENU, MENU, MENU]);
    r.hold('s1', 'hi', undefined, MENU, 3);
    for (let i = 0; i < 3; i++) {
      tick(60_000);
      await r.ready('s1');
    }
    expect(tried).toEqual(['hi', 'hi', 'hi']);
    expect(gaveUp).toHaveLength(1);
    expect(r.all()).toMatchObject([{ state: 'gave-up', tries: 3, of: 3, detail: 'Claude is showing a menu' }]);
    tick(60_000);
    await r.ready('s1');
    expect(tried).toHaveLength(3); // given up: never on its own again
  });

  test('0 resends: given up at once, nothing tried', async () => {
    const { r, tried, gaveUp } = setup();
    const out = r.hold('s1', 'hi', undefined, NOT_READY, 0);
    expect(out).toMatchObject({ ok: false, detail: "Claude's input box isn't showing", resend: expect.any(String) });
    expect(gaveUp).toHaveLength(1);
    await r.ready('s1');
    expect(tried).toEqual([]);
  });

  test('a resend held for a reason that cannot pass (or partly typed) gives up at once', async () => {
    const typed: SendResult = { ok: false, held: 'error', detail: "Your text is in Claude's input box but wasn't sent: Claude is showing a menu" };
    const { r, gaveUp } = setup([typed]);
    r.hold('s1', 'hi', undefined, MENU, 5);
    await r.ready('s1');
    expect(gaveUp).toMatchObject([{ tries: 1, detail: typed.detail }]);
  });

  test('backs off after a held resend: the next try waits', async () => {
    const { r, tried, tick } = setup([MENU, SENT]);
    r.hold('s1', 'hi', undefined, MENU, 2);
    await r.ready('s1');
    await r.ready('s1');
    expect(tried).toHaveLength(1);
    expect(r.all()[0].tries).toBe(1);
    tick(5_000);
    await r.ready('s1');
    expect(tried).toHaveLength(2);
    expect(r.all()).toEqual([]);
  });

  test('several held for one session go in order, one per ready', async () => {
    const { r, tried } = setup();
    r.hold('s1', 'first', undefined, MENU, 1);
    expect(r.waiting('s1')).toBe(true);
    r.hold('s1', 'second', undefined, { ok: false, held: 'not-ready', detail: 'An earlier message is still waiting' }, 1);
    await r.ready('s1');
    expect(tried).toEqual(['first']);
    await r.ready('s1');
    expect(tried).toEqual(['first', 'second']);
  });

  test('one try at a time per session: a second ready while one is typing does nothing', async () => {
    let release!: (x: SendResult) => void;
    const r = new Resends({ attempt: () => new Promise((res) => (release = res)), gaveUp: () => {}, changed: () => {}, now: () => 0 });
    r.hold('s1', 'a', undefined, MENU, 1);
    r.hold('s1', 'b', undefined, MENU, 1);
    const first = r.ready('s1');
    await r.ready('s1');
    release(SENT);
    await first;
    expect(r.all().map((p) => p.text)).toEqual(['b']);
  });

  test('cancel (edit or delete) stops it and gives the text back; not while it is being typed', async () => {
    let release!: (x: SendResult) => void;
    const tried: string[] = [];
    const r = new Resends({ attempt: (p) => (tried.push(p.text), new Promise((res) => (release = res))), gaveUp: () => {}, changed: () => {}, now: () => 0 });
    const a = (r.hold('s1', 'a', undefined, MENU, 1) as { resend: string }).resend;
    expect(r.cancel(a)?.text).toBe('a');
    expect(r.all()).toEqual([]);
    const b = (r.hold('s1', 'b', undefined, MENU, 1) as { resend: string }).resend;
    const typing = r.ready('s1');
    expect(r.cancel(b)).toBeNull(); // too late: it may be in the box already, so it isn't handed back to send twice
    release(SENT);
    await typing;
    expect(tried).toEqual(['b']);
    expect(r.cancel('nope')).toBeNull();
  });

  test('a new reply to the same ask supersedes the waiting one', async () => {
    const { r, tried } = setup();
    r.hold('s1', 'old answer', 'ask-1', MENU, 1);
    expect(r.waiting('s1', 'ask-1')).toBe(false); // only that ask's reply waits: the new one needn't queue behind it
    r.hold('s1', 'new answer', 'ask-1', MENU, 1);
    expect(r.all().map((p) => p.text)).toEqual(['new answer']);
    await r.ready('s1');
    expect(tried).toEqual(['new answer']);
  });

  test('an attempt that is no longer wanted (null: its ask closed) is dropped, not given up', async () => {
    const { r, gaveUp } = setup([null]);
    r.hold('s1', 'answer', 'ask-1', MENU, 1);
    await r.ready('s1');
    expect(r.all()).toEqual([]);
    expect(gaveUp).toEqual([]);
  });

  test('dropSession (muted, removed, ended) cancels all of its messages, and only its own', async () => {
    const { r, tried } = setup();
    r.hold('s1', 'a', undefined, MENU, 1);
    r.hold('s2', 'b', undefined, MENU, 1);
    r.dropSession('s1');
    await r.ready('s1');
    await r.ready('s2');
    expect(tried).toEqual(['b']);
  });

  test('a session dropped while its message is being typed does not bring it back', async () => {
    let release!: (x: SendResult) => void;
    const r = new Resends({ attempt: () => new Promise((res) => (release = res)), gaveUp: () => {}, changed: () => {}, now: () => 0 });
    r.hold('s1', 'a', undefined, MENU, 1);
    const typing = r.ready('s1');
    r.dropSession('s1');
    release(MENU);
    await typing;
    expect(r.all()).toEqual([]);
  });

  test('every change is reported, for the Snapshot', async () => {
    const { r, changes } = setup();
    r.hold('s1', 'a', undefined, MENU, 1);
    expect(changes()).toBe(1);
    await r.ready('s1');
    expect(changes()).toBe(2);
  });
});
