// npm run site:shots: only tests/site/*.site.ts, kept out of the e2e and acceptance projects.
import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: '.', testMatch: /\.site\.ts$/, reporter: 'line', timeout: 120_000, workers: 2 });
