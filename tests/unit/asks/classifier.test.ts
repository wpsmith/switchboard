// Model classifier tests. Uses fake clients - Bedrock can't run in a container.

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClassifier, CLASSIFIER_SYSTEM, bedrockAws, makeClient, parseVerdict } from '../../../src/main/asks/classifier.js';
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
      // Checked live on Bedrock (Task G1): structured outputs refuse an object schema without this, with a 400.
      expect(schema.additionalProperties).toBe(false);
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

// Task G1: a local model through Ollama's Anthropic Messages API (spec 6.4.1). Checked live against Ollama 0.40.17
// with qwen3: `thinking: disabled` is honoured, `output_config.format` is not, so the system prompt asks for JSON.
describe('ollama provider', () => {
  const ok = (text: string) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });

  it("sends the chosen model, thinking off, and asks for JSON in the system prompt", async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok('{"is_ask":true,"blocked":false,"options":["a","b"]}'));
    const { classify, status } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any });
    expect(await classify('Should I use a or b?')).toEqual({ isAsk: true, blocked: false, options: ['a', 'b'] });
    const call = fake.messages.create.mock.calls[0][0];
    expect(call.model).toBe('qwen3');
    expect(call.thinking).toEqual({ type: 'disabled' });
    expect(call.system.startsWith(CLASSIFIER_SYSTEM)).toBe(true);
    expect(call.system).toMatch(/JSON/);
    expect(call.system).toMatch(/is_ask/);
    expect(status()).toBe('model');
  });

  it('parses JSON wrapped in prose or a code fence', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok('Sure! Here it is:\n```json\n{"is_ask": false, "blocked": false, "options": []}\n```'));
    const { classify } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any });
    expect(await classify('All tests pass and the branch is pushed.')).toEqual({ isAsk: false, blocked: false, options: [] });
  });

  it('with no model set up, is rules only and never calls', async () => {
    const fake = makeFakeClient();
    const { classify, status } = createClassifier({ provider: 'ollama' }, { client: fake as any });
    expect(await classify('Should I continue?')).toBeNull();
    expect(fake.messages.create).not.toHaveBeenCalled();
    expect(status()).toBe('rules-only');
  });

  it('an answer with no JSON verdict counts as an error: rules only', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok('This message is a request for information.'));
    const { classify, status } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any });
    expect(await classify('I need the staging URL; using the default for now.')).toBeNull();
    expect(status()).toBe('rules-only');
  });

  it('makes an Anthropic client pointed at Ollama', () => {
    const c = makeClient({ provider: 'ollama', model: 'qwen3' }) as unknown as { baseURL: string };
    expect(c.baseURL).toBe('http://127.0.0.1:11434');
  });
});

describe('settings that change while the app runs', () => {
  it('reads the settings on each call, so a new provider or model applies at once', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue({ content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }], stop_reason: 'end_turn' });
    let cfg: Settings['classifier'] = { provider: 'off' };
    const { classify, status } = createClassifier(() => cfg, { client: fake as any });
    expect(await classify('Should I continue?')).toBeNull();
    expect(status()).toBe('rules-only');
    cfg = { provider: 'ollama', model: 'qwen3' };
    expect(status()).toBe('model');
    expect(await classify('Should I continue?')).not.toBeNull();
    expect(fake.messages.create.mock.calls[0][0].model).toBe('qwen3');
  });

  it('a failure for one setup does not mark the next one rules only', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValueOnce(new Error('connection refused'));
    let cfg: Settings['classifier'] = { provider: 'ollama', model: 'qwen3' };
    const { classify, status } = createClassifier(() => cfg, { client: fake as any });
    await classify('Should I continue?');
    expect(status()).toBe('rules-only');
    cfg = { provider: 'ollama', model: 'qwen3-coder' };
    expect(status()).toBe('model');
  });
});

describe('parseVerdict (lenient JSON)', () => {
  it('takes the first JSON object in the text', () => {
    expect(parseVerdict('{"is_ask":true,"blocked":true,"options":["x"]}')).toEqual({ isAsk: true, blocked: true, options: ['x'] });
    expect(parseVerdict('Answer: {"is_ask": true, "blocked": false, "options": ["use {braces}", "b"]} and {"is_ask": false}')).toEqual({ isAsk: true, blocked: false, options: ['use {braces}', 'b'] });
  });

  it('skips a thinking block and objects that are not a verdict', () => {
    expect(parseVerdict('<think>maybe {"is_ask": true}</think>{"is_ask":false,"blocked":false,"options":[]}')).toEqual({ isAsk: false, blocked: false, options: [] });
    expect(parseVerdict('{"note": 1} then {"is_ask": true, "blocked": false, "options": []}')).toEqual({ isAsk: true, blocked: false, options: [] });
  });

  it('defaults a missing blocked or options, and keeps only string options', () => {
    expect(parseVerdict('{"is_ask": true}')).toEqual({ isAsk: true, blocked: false, options: [] });
    expect(parseVerdict('{"is_ask": true, "blocked": false, "options": ["a", 2, null]}')).toEqual({ isAsk: true, blocked: false, options: ['a'] });
  });

  it('returns null when there is no verdict', () => {
    expect(parseVerdict('')).toBeNull();
    expect(parseVerdict('no json here')).toBeNull();
    expect(parseVerdict('{"is_ask": "yes"}')).toBeNull();
    expect(parseVerdict('{"is_ask": tru')).toBeNull();
  });
});
