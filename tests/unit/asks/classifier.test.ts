// Model classifier tests. Uses fake clients - Bedrock can't run in a container.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createClassifier, CLASSIFIER_SYSTEM } from '../../../src/main/asks/classifier.js';
import type { Settings } from '../../../src/shared/types.js';

// Fake client matching the MessagesClient shape
interface FakeClient {
  messages: {
    create: ReturnType<typeof vi.fn>;
  };
}

function makeFakeClient(): FakeClient {
  return {
    messages: {
      create: vi.fn(),
    },
  };
}

describe('createClassifier', () => {
  describe('bedrock provider', () => {
    let cfg: Settings['classifier'];
    let fakeClient: FakeClient;

    beforeEach(() => {
      cfg = { provider: 'bedrock', region: 'us-west-2', profile: 'qa-dev' };
      fakeClient = makeFakeClient();
    });

    it('sends bedrock request with correct model and output config', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      await classify('Should I continue?');

      expect(fakeClient.messages.create).toHaveBeenCalledTimes(1);
      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.model).toBe('anthropic.claude-haiku-5-5');
      expect(call.max_tokens).toBe(256);
      expect(call.output_config?.effort).toBe('low');
      expect(call.output_config?.format?.type).toBe('json_schema');

      // Verify schema structure includes required properties with correct types
      const schema = call.output_config?.format?.schema;
      expect(schema).toBeDefined();
      expect(schema.properties).toBeDefined();
      expect(schema.properties.is_ask).toEqual({ type: 'boolean' });
      expect(schema.properties.blocked).toEqual({ type: 'boolean' });
      expect(schema.properties.options).toEqual({
        type: 'array',
        items: { type: 'string' }
      });
    });

    it('sends exactly one user message equal to the input text', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      const text = 'Should I continue with the deployment?';
      await classify(text);

      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.messages).toHaveLength(1);
      expect(call.messages[0].role).toBe('user');
      expect(call.messages[0].content).toBe(text);
    });

    it('sends CLASSIFIER_SYSTEM as system parameter', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      await classify('Should I continue?');

      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.system).toBe(CLASSIFIER_SYSTEM);
    });

    it('returns parsed result on success', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [
          { type: 'text', text: '{"is_ask":true,"blocked":true,"options":["Yes","No"]}' },
        ],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      const result = await classify('Should I continue?');

      expect(result).toEqual({
        isAsk: true,
        blocked: true,
        options: ['Yes', 'No'],
      });
    });

    it('returns null and flips status to rules-only on API error', async () => {
      fakeClient.messages.create.mockRejectedValue(new Error('API error'));

      const { classify, status } = createClassifier(cfg, { client: fakeClient as any });
      expect(status()).toBe('model');

      const result = await classify('Should I continue?');

      expect(result).toBeNull();
      expect(status()).toBe('rules-only');
    });

    it('returns null and flips status to rules-only on refusal', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [],
        stop_reason: 'refusal',
      });

      const { classify, status } = createClassifier(cfg, { client: fakeClient as any });
      expect(status()).toBe('model');

      const result = await classify('Should I continue?');

      expect(result).toBeNull();
      expect(status()).toBe('rules-only');
    });

    it('aborts a request after 10 000 ms and treats it as an error (Ruling 22)', async () => {
      vi.useFakeTimers();
      try {
        fakeClient.messages.create.mockReturnValue(new Promise(() => {}));
        const { classify, status } = createClassifier(cfg, { client: fakeClient as any });
        let result: unknown = 'pending';
        const done = classify('Should I continue?').then((r) => (result = r));

        await vi.advanceTimersByTimeAsync(9_999);
        expect(result).toBe('pending');
        expect(status()).toBe('model');

        await vi.advanceTimersByTimeAsync(1);
        await done;
        expect(result).toBeNull();
        expect(status()).toBe('rules-only');
        expect(fakeClient.messages.create.mock.calls[0][1]?.signal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('flips status back to model on next successful call', async () => {
      fakeClient.messages.create
        .mockRejectedValueOnce(new Error('API error'))
        .mockResolvedValueOnce({
          content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
          stop_reason: 'end_turn',
        });

      const { classify, status } = createClassifier(cfg, { client: fakeClient as any });

      await classify('First call');
      expect(status()).toBe('rules-only');

      await classify('Second call');
      expect(status()).toBe('model');
    });
  });

  describe('anthropic provider', () => {
    let cfg: Settings['classifier'];
    let fakeClient: FakeClient;

    beforeEach(() => {
      cfg = { provider: 'anthropic' };
      fakeClient = makeFakeClient();
    });

    it('uses claude-haiku-5-5 model for anthropic provider', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      await classify('Should I continue?');

      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.model).toBe('claude-haiku-5-5');
    });
  });

  describe('gateway provider', () => {
    let cfg: Settings['classifier'];
    let fakeClient: FakeClient;

    beforeEach(() => {
      cfg = { provider: 'gateway', baseUrl: 'http://localhost:8080' };
      fakeClient = makeFakeClient();
    });

    it('uses claude-haiku-5-5 model for gateway provider', async () => {
      fakeClient.messages.create.mockResolvedValue({
        content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }],
        stop_reason: 'end_turn',
      });

      const { classify } = createClassifier(cfg, { client: fakeClient as any });
      await classify('Should I continue?');

      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.model).toBe('claude-haiku-5-5');
    });
  });

  describe('off provider', () => {
    it('never calls client and reports rules-only', async () => {
      const cfg: Settings['classifier'] = { provider: 'off' };
      const fakeClient = makeFakeClient();

      const { classify, status } = createClassifier(cfg, { client: fakeClient as any });

      const result = await classify('Should I continue?');

      expect(result).toBeNull();
      expect(fakeClient.messages.create).not.toHaveBeenCalled();
      expect(status()).toBe('rules-only');
    });
  });
});
