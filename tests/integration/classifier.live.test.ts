// Live classifier test - only runs when SWITCHBOARD_LIVE_MODEL=1
// Makes real API calls to Bedrock - costs money.

import { describe, it, expect } from 'vitest';
import { createClassifier } from '../../src/main/asks/classifier.js';
import type { Settings } from '../../src/shared/types.js';

const ENABLED = process.env.SWITCHBOARD_LIVE_MODEL === '1';

describe.skipIf(!ENABLED)('classifier live', () => {
  it('calls real bedrock haiku and returns structured output', async () => {
    const cfg: Settings['classifier'] = {
      provider: 'bedrock',
      region: process.env.AWS_REGION ?? 'us-west-2',
    };

    const { classify, status, model } = createClassifier(cfg, { log: () => {} });
    expect(status()).toBe('model');

    // Must answer: through Haiku 5.5, or the Haiku 4.5 fallback on an account without 5.5 (spec 6.4.1).
    const t0 = performance.now();
    const result = await classify('Should I continue with the deployment?');
    const ms = Math.round(performance.now() - t0);
    expect(result, 'live call failed: check AWS credentials and permissions').not.toBeNull();
    expect(typeof result!.isAsk).toBe('boolean');
    expect(typeof result!.blocked).toBe('boolean');
    expect(Array.isArray(result!.options)).toBe(true);
    expect(status()).toBe('model');
    expect(model()).toMatch(/^anthropic\.claude-haiku-(?:5-5|4-5)$/);
    process.stderr.write(`live classifier model: ${model()} in ${ms} ms, verdict: ${JSON.stringify(result)}\n`);
  }, 30000);

  it('handles non-ask text', async () => {
    const cfg: Settings['classifier'] = {
      provider: 'bedrock',
      region: process.env.AWS_REGION ?? 'us-west-2',
    };

    const { classify } = createClassifier(cfg);
    const result = await classify('The deployment completed successfully.');

    if (result !== null) {
      expect(result.isAsk).toBe(false);
    }
  }, 30000);

  it('extracts options from clear choices', async () => {
    const cfg: Settings['classifier'] = {
      provider: 'bedrock',
      region: process.env.AWS_REGION ?? 'us-west-2',
    };

    const { classify } = createClassifier(cfg);
    const result = await classify('Should I use staging or production?');

    if (result !== null && result.isAsk) {
      expect(result.options.length).toBeGreaterThan(0);
    }
  }, 30000);
});

// Task G1: a local model through the real Ollama (it must be running, with the model pulled). Free, but loads the
// model, so it runs only with SWITCHBOARD_LIVE_MODEL=1 like the rest. SWITCHBOARD_LIVE_OLLAMA_MODEL picks it (qwen3).
describe.skipIf(!ENABLED)('classifier live, Ollama', () => {
  const model = process.env.SWITCHBOARD_LIVE_OLLAMA_MODEL ?? 'qwen3';

  it('finds Ollama ready with the model', async () => {
    const { ollamaSetup } = await import('../../src/main/models/ollama.js');
    expect((await ollamaSetup(model)).state).toBe('ready');
  });

  it('answers through the Anthropic Messages API with a JSON verdict, thinking off', async () => {
    const { classify, status } = createClassifier({ provider: 'ollama', model });
    const ask = await classify('Should I deploy to staging or production first?');
    expect(ask?.isAsk).toBe(true);
    expect(status()).toBe('model');
    const done = await classify('All 42 tests pass and the branch is pushed. The release notes are in CHANGELOG.md.');
    expect(done?.isAsk).toBe(false);
  }, 60000);
});
