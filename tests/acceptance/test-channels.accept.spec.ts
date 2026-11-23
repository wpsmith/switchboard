// The e2e test channels (inbox:__calls, __notify, __patch, __cli) open only with FakeCore; the real Core app has none.
import { test, expect } from '@playwright/test';
import { launchAccept, type Accept } from './harness';

let acc: Accept;
test.beforeEach(async () => { acc = await launchAccept(); });
test.afterEach(async () => { await acc?.close(); });

test('the real Core app listens on no test channel, and __calls rejects', async () => {
  const counts = await acc.electronApp().evaluate(({ ipcMain }) =>
    ['inbox:__notify', 'inbox:__patch', 'inbox:__cli'].map((c) => ipcMain.listenerCount(c)));
  expect(counts).toEqual([0, 0, 0]);
  const calls = await acc.window.evaluate(() =>
    (window as unknown as { inbox: { __calls(): Promise<unknown> } }).inbox.__calls().then(() => 'answered', () => 'rejected'));
  expect(calls).toBe('rejected');
});
