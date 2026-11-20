import { test, expect } from '@playwright/test';
import { launchFake } from './app';

test('app opens a window titled Switchboard', async () => {
  const f = await launchFake();
  expect(await f.window.title()).toBe('Switchboard');
  await f.close();
});
