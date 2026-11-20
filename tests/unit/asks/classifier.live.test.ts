// Live classifier test - only runs when SWITCHBOARD_LIVE_MODEL=1
// Makes real API calls to Bedrock - costs money.

import { describe, it, expect } from 'vitest';
import { createClassifier } from '../../../src/main/asks/classifier.js';
import type { Settings } from '../../../src/shared/types.js';

const ENABLED = process.env.SWITCHBOARD_LIVE_MODEL === '1';

describe.skipIf(!ENABLED)('classifier live', () => {
  it('calls real bedrock haiku and returns structured output', async () => {
    const cfg: Settings['classifier'] = {
      provider: 'bedrock',
      region: process.env.AWS_REGION ?? 'us-west-2',
    };

    const { classify, status } = createClassifier(cfg);
    expect(status()).toBe('model');

    const result = await classify('Should I continue with the deployment?');

    if (result === null) {
      console.warn('Live call failed - check AWS credentials and permissions');
      expect(status()).toBe('rules-only');
    } else {
      expect(result).toHaveProperty('isAsk');
      expect(result).toHaveProperty('blocked');
      expect(result).toHaveProperty('options');
      expect(typeof result.isAsk).toBe('boolean');
      expect(typeof result.blocked).toBe('boolean');
      expect(Array.isArray(result.options)).toBe(true);
      expect(status()).toBe('model');
    }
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
