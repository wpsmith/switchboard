import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    // The live gateway test calls a real, paid endpoint: only `npm run test:live` (which sets SWITCHBOARD_LIVE) runs it.
    exclude: process.env.SWITCHBOARD_LIVE ? configDefaults.exclude : [...configDefaults.exclude, 'tests/integration/openai-gateway.live.test.ts'],
    globals: true,
    testTimeout: 120000, hookTimeout: 120000,
    passWithNoTests: true,
    globalSetup: ['tests/tmux-sweep.ts'],   // clears tmux servers and sockets crashed runs left behind
    // One file at a time: each file starts tmux servers or a Docker container, and running them together on a busy Mac
    // made their own timing checks fail.
    fileParallelism: false
  }
});
