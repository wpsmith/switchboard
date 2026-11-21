// Model classifier tests. Uses fake clients - Bedrock can't run in a container.

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClassifier, CLASSIFIER_SYSTEM, bedrockAws, makeClient } from '../../../src/main/asks/classifier.js';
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
      cfg = { provider: 'bedrock', region: 'us-west-2', profile: 'dev-profile' };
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

// Spec 6.4.1: Bedrock with the AWS profile and region Claude Code uses. Only Claude's settings.json `env`
// block is read (a temp copy here); never ~/.aws.
describe('bedrockAws', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cls-'));
  const settings = (json: unknown): string => {
    const f = path.join(tmp, `${Math.random()}.json`);
    fs.writeFileSync(f, typeof json === 'string' ? json : JSON.stringify(json));
    return f;
  };
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("uses AWS_PROFILE and AWS_REGION from Claude Code's settings env first", () => {
    const f = settings({ env: { AWS_PROFILE: 'claude-prof', AWS_REGION: 'eu-west-1', OTHER: 'x' }, hooks: {} });
    expect(bedrockAws({ provider: 'bedrock', profile: 'dev-profile', region: 'us-east-1' }, f)).toEqual({ awsProfile: 'claude-prof', awsRegion: 'eu-west-1' });
  });

  it('falls back to Settings.classifier, then us-west-2', () => {
    const f = settings({ env: { AWS_PROFILE: 'claude-prof' } });
    expect(bedrockAws({ provider: 'bedrock', region: 'us-east-1' }, f)).toEqual({ awsProfile: 'claude-prof', awsRegion: 'us-east-1' });
    expect(bedrockAws({ provider: 'bedrock', profile: 'dev-profile' }, settings({}))).toEqual({ awsProfile: 'dev-profile', awsRegion: 'us-west-2' });
  });

  it('a missing or unreadable settings file, or non-string values, count as unset', () => {
    const cfg = { provider: 'bedrock' as const, profile: 'dev-profile' };
    expect(bedrockAws(cfg, path.join(tmp, 'missing.json'))).toEqual({ awsProfile: 'dev-profile', awsRegion: 'us-west-2' });
    expect(bedrockAws(cfg, settings('{ not json'))).toEqual({ awsProfile: 'dev-profile', awsRegion: 'us-west-2' });
    expect(bedrockAws(cfg, settings({ env: { AWS_PROFILE: 7, AWS_REGION: '' } }))).toEqual({ awsProfile: 'dev-profile', awsRegion: 'us-west-2' });
    expect(bedrockAws({ provider: 'bedrock' }, settings({ env: null }))).toEqual({ awsProfile: undefined, awsRegion: 'us-west-2' });
  });

  it("the Bedrock client gets the profile and region from the settings.json appPaths() names (I11)", () => {
    const was = process.env.SWITCHBOARD_CLAUDE_SETTINGS;
    process.env.SWITCHBOARD_CLAUDE_SETTINGS = settings({ env: { AWS_PROFILE: 'claude-prof', AWS_REGION: 'eu-west-1' } });
    try {
      // Building the client reads no credentials; they're resolved on the first request, which isn't made here.
      const c = makeClient({ provider: 'bedrock', profile: 'dev-profile' }) as unknown as { awsProfile: string | null; awsRegion: string };
      expect([c.awsProfile, c.awsRegion]).toEqual(['claude-prof', 'eu-west-1']);
    } finally {
      if (was === undefined) delete process.env.SWITCHBOARD_CLAUDE_SETTINGS;
      else process.env.SWITCHBOARD_CLAUDE_SETTINGS = was;
    }
  });
});
