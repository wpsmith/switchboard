import { test, expect } from '@playwright/test';
import { _electron as electron } from 'playwright';

test('app opens a window titled Switchboard', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'] });
  const win = await app.firstWindow();
  expect(await win.title()).toBe('Switchboard');
  await app.close();
});
