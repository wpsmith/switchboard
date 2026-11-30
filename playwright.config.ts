import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/tmux-sweep.ts',   // clears tmux servers and sockets crashed runs left behind
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'line',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'e2e',
      testMatch: /.*\.spec\.ts/,
      testIgnore: /.*\.accept\.spec\.ts/,
      // Playwright uses the project timeout for a worker's teardown too, and closing Electron on a loaded Mac took
      // over the 30 s default ("Worker teardown timeout"). There is no separate setting, so each test gets 90 s too.
      timeout: 90_000,
      workers: 4,
    },
    {
      name: 'accept',
      testMatch: /tests\/acceptance\/.*\.accept\.spec\.ts/,
      timeout: 180000,
      workers: 1,
    },
  ],
});
