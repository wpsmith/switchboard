import { test, expect } from '@playwright/test';
import { _electron as electron } from 'playwright';

test('app opens a window titled Agent Inbox', async () => {
  const app = await electron.launch({ args: ['out/main/index.js'] });
  const win = await app.firstWindow();
  expect(await win.title()).toBe('Agent Inbox');
  await app.close();
});
