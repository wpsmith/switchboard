import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Real model inference on the CPU in Docker: slow, and it slows whatever runs beside it. These run in their own step,
 * after the other integration files (test-impact's int-model, SB_INT=model), and never in the plain int run.
 */
export const MODEL_INT = ['tests/integration/openai-gateway.int.test.ts', 'tests/integration/insights-ollama.int.test.ts', 'tests/integration/classifier-ollama.int.test.ts', 'tests/integration/titles-ollama.int.test.ts', 'tests/integration/summary-ollama.int.test.ts'];
const model = process.env.SB_INT === 'model';

export default defineConfig({
  test: {
    include: model ? MODEL_INT : ['tests/integration/**/*.test.ts'],
    // The live gateway test calls a real, paid endpoint: only `npm run test:live` (which sets SWITCHBOARD_LIVE) runs it.
    exclude: [...configDefaults.exclude, ...(model ? [] : MODEL_INT), ...(process.env.SWITCHBOARD_LIVE ? [] : ['tests/integration/openai-gateway.live.test.ts'])],
    globals: true,
    testTimeout: model ? 300_000 : 120_000, hookTimeout: model ? 900_000 : 120_000,
    passWithNoTests: true,
    globalSetup: ['tests/tmux-sweep.ts'],   // clears tmux servers and sockets crashed runs left behind
    // One file at a time: each file starts tmux servers or a Docker container, and running them together on a busy Mac
    // made their own timing checks fail.
    fileParallelism: false
  }
});
