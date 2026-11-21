import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    globals: true,
    testTimeout: 120000, hookTimeout: 120000,
    passWithNoTests: true
  }
});
