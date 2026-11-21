import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    globals: true,
    testTimeout: 120000, hookTimeout: 120000,
    passWithNoTests: true,
    // One file at a time: each file starts tmux servers or a Docker container, and running them together on a busy Mac
    // made their own timing checks fail.
    fileParallelism: false
  }
});
