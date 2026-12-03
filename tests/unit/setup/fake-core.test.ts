// FakeCore's Setup (setup spec 3.9): what the e2e tests drive the Setup screen with. Each setupCheck shows the next
// fixture state; setupAct takes a row through busy to done, or to failed with its failWith.
import { expect, test } from 'vitest';
import { FakeCore, type FakeSetup } from '../../../src/main/fake-core';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { SetupRow, Snapshot } from '../../../src/shared/types';

const BASE = { machines: [], sessions: [], asks: [], todos: [], reviews: [], settings: DEFAULT_SETTINGS, classifierStatus: 'rules-only' };
const fake = (setup: FakeSetup[]) => FakeCore.fromFile(JSON.stringify({ ...BASE, setup }));
const FIRST: FakeSetup = { checkedAt: null, rows: [{ id: 'claude', state: 'checking' }] };
const SECOND: FakeSetup = {
  checkedAt: 1,
  rows: [
    { id: 'aws', state: 'update', action: 'update', version: '2.96.0', latest: '2.106.0' },
    { id: 'tmux', state: 'missing', action: 'install', failWith: "The download's SHA-256 doesn't match. Nothing was installed." },
    { id: 'herdr', state: 'update', note: 'Run `herdr update`.' }
  ]
};

test('no setup until the first check; each check shows the next state, then keeps the last', async () => {
  const f = fake([FIRST, SECOND]);
  const setup = async () => (await f.api.getSnapshot()).setup;
  expect(await setup()).toBeUndefined();
  await f.api.setupCheck();
  expect(await setup()).toEqual({ ...FIRST, updates: 0 });
  await f.api.setupCheck(true);
  expect(await setup()).toEqual({ checkedAt: 1, updates: 1, rows: SECOND.rows.map(({ failWith: _, ...r }) => r) }); // herdr has no button
  await f.api.setupCheck();
  expect((await setup())?.checkedAt).toBe(1);
  expect(f.calls.filter((c) => c.method === 'setupCheck')).toEqual([{ method: 'setupCheck', args: [] }, { method: 'setupCheck', args: [true] }, { method: 'setupCheck', args: [] }]);
});

test('Update: busy 0, 50, 100, then done at the new version; failWith: failed, and the call rejects', async () => {
  const f = fake([SECOND]);
  await f.api.setupCheck();
  const seen: SetupRow[] = [];
  f.api.onSnapshot((s: Snapshot) => {
    const r = s.setup?.rows.find((x) => x.id === 'aws');
    if (r) seen.push(r);
  });
  await f.api.setupAct('aws');
  expect(seen.map((r) => r.progress?.done ?? r.state)).toEqual([0, 50, 100, 'done']);
  expect(seen.at(-1)).toEqual({ id: 'aws', state: 'done', version: '2.106.0' });
  expect((await f.api.getSnapshot()).setup?.updates).toBe(0);
  await expect(f.api.setupAct('tmux')).rejects.toThrow("The download's SHA-256 doesn't match. Nothing was installed.");
  expect((await f.api.getSnapshot()).setup?.rows.find((r) => r.id === 'tmux')).toEqual({ id: 'tmux', state: 'failed', action: 'install', error: "The download's SHA-256 doesn't match. Nothing was installed." });
});

test('cancel puts the row back', async () => {
  const f = fake([SECOND]);
  await f.api.setupCheck();
  const act = f.api.setupAct('aws');
  await f.api.setupCancel('aws');
  await act;
  expect((await f.api.getSnapshot()).setup?.rows[0]).toEqual(SECOND.rows[0]);
});
