import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'html',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'e2e',
      testMatch: /.*\.spec\.ts/,
      testIgnore: /.*\.accept\.spec\.ts/,
    },
    {
      name: 'accept',
      testMatch: /tests\/acceptance\/.*\.accept\.spec\.ts/,
      timeout: 180000,
      use: {
        ...devices['Desktop Chrome'],
      },
      workers: 1,
    },
  ],
});
