// Model classifier tests. Uses fake clients - Bedrock can't run in a container.

import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TITLE_SYSTEM, titlePrompt } from '../../../src/main/notify/titles.js';
import { createClassifier, CLASSIFIER_SYSTEM, bedrockAuth, bedrockAws, makeClient, parseVerdict } from '../../../src/main/asks/classifier.js';
import type { Settings } from '../../../src/shared/types.js';
import { APIError } from '@anthropic-ai/sdk';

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
      // Haiku 5.5 refuses a non-default temperature, and API version 2026-10-21 refuses one on every model: none is sent.
      expect(call).not.toHaveProperty('temperature');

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

  // Spec 6.4.1: the Anthropic API is listed as coming soon. A settings file that still names it means rules only.
  describe('anthropic provider (coming soon)', () => {
    it('never calls and reports rules-only', async () => {
      const fakeClient = makeFakeClient();
      const { classify, status } = createClassifier({ provider: 'anthropic' }, { client: fakeClient as any });
      expect(await classify('Should I continue?')).toBeNull();
      expect(fakeClient.messages.create).not.toHaveBeenCalled();
      expect(status()).toBe('rules-only');
      expect(() => makeClient({ provider: 'anthropic' })).toThrow();
    });
  });

  // Spec 6.4.1: an OpenAI-compatible gateway, asked for the model it names, like a local model (JSON in the prompt).
  describe('gateway provider', () => {
    const ok = { content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }], stop_reason: 'end_turn' };

    it('asks for its own model, with JSON in the system prompt, and never falls back to Haiku', async () => {
      const fakeClient = makeFakeClient();
      fakeClient.messages.create.mockResolvedValue(ok);
      const cfg: Settings['classifier'] = { provider: 'gateway', baseUrl: 'http://localhost:8080/v1', gatewayModel: 'gpt-5.4-mini' };
      const { classify, status, model } = createClassifier(cfg, { client: fakeClient as any, log: () => {} });
      expect(await classify('Should I continue?')).toEqual({ isAsk: true, blocked: false, options: [] });
      const call = fakeClient.messages.create.mock.calls[0][0];
      expect(call.model).toBe('gpt-5.4-mini');
      expect(call.system).toMatch(/JSON/);
      expect(call.thinking).toBeUndefined();
      expect(call.temperature).toBe(0);
      expect(status()).toBe('model');
      expect(model()).toBe('gpt-5.4-mini');
    });

    it.each([
      ['no URL', { gatewayModel: 'm' }],
      ['no model', { baseUrl: 'https://gw.example.com/v1' }],
      ['a URL that is not http or https', { baseUrl: 'file:///etc/passwd', gatewayModel: 'm' }]
    ])('with %s, is rules only and never calls', async (_, extra) => {
      const fakeClient = makeFakeClient();
      const { classify, status } = createClassifier({ provider: 'gateway', ...extra }, { client: fakeClient as any });
      expect(await classify('Should I continue?')).toBeNull();
      expect(fakeClient.messages.create).not.toHaveBeenCalled();
      expect(status()).toBe('rules-only');
    });

    it('a new or cleared key is a new setup: a failure with the old key does not stick', async () => {
      const fakeClient = makeFakeClient();
      fakeClient.messages.create.mockRejectedValueOnce(new Error('401')).mockResolvedValue(ok);
      let key: string | undefined = 'old';
      const cfg: Settings['classifier'] = { provider: 'gateway', baseUrl: 'http://localhost:8080/v1', gatewayModel: 'm' };
      const { classify, status } = createClassifier(cfg, { client: fakeClient as any, secrets: { get: () => key } });
      await classify('Should I continue?');
      expect(status()).toBe('rules-only');
      key = 'new';
      expect(status()).toBe('model');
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

// Spec 6.4.1: Bedrock signs in with a Bedrock API key (a bearer token) when one is saved, else an AWS profile.
describe('Bedrock sign-in', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-auth-'));
  const file = (json: unknown): string => {
    const f = path.join(tmp, `${Math.random()}.json`);
    fs.writeFileSync(f, JSON.stringify(json));
    return f;
  };
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('a saved key wins over any profile; then the profile, saying where it came from; else neither', () => {
    const claude = file({ env: { AWS_PROFILE: 'claude-prof' } }), none = file({});
    expect(bedrockAuth({ provider: 'bedrock', profile: 'p' }, true, claude)).toEqual({ using: 'key' });
    expect(bedrockAuth({ provider: 'bedrock', profile: 'p' }, false, claude)).toEqual({ using: 'profile', profile: 'claude-prof', fromClaude: true });
    expect(bedrockAuth({ provider: 'bedrock', profile: 'p' }, false, none)).toEqual({ using: 'profile', profile: 'p', fromClaude: false });
    expect(bedrockAuth({ provider: 'bedrock' }, false, none)).toEqual({ using: 'none' });
  });

  it('the client takes the key as its apiKey (sent as a bearer token), and needs a key or a profile', () => {
    const was = process.env.SWITCHBOARD_CLAUDE_SETTINGS;
    process.env.SWITCHBOARD_CLAUDE_SETTINGS = file({});
    try {
      const c = makeClient({ provider: 'bedrock', region: 'eu-west-1' }, 'bedrock-key-1') as unknown as { apiKey: string | null; awsRegion: string };
      expect([c.apiKey, c.awsRegion]).toEqual(['bedrock-key-1', 'eu-west-1']);
      expect(() => makeClient({ provider: 'bedrock' })).toThrow(/Bedrock API key or an AWS profile/);
    } finally {
      if (was === undefined) delete process.env.SWITCHBOARD_CLAUDE_SETTINGS;
      else process.env.SWITCHBOARD_CLAUDE_SETTINGS = was;
    }
  });

  it("the classifier passes the saved key, and reports the sign-in only for Bedrock", () => {
    const secrets = { get: (n: string) => (n === 'bedrock' ? 'k' : undefined) };
    expect(createClassifier({ provider: 'bedrock' }, { secrets }).auth()).toEqual({ using: 'key' });
    expect(createClassifier({ provider: 'ollama', model: 'q' }, { secrets }).auth()).toBeUndefined();
  });

  it('the gateway client goes to the base URL', () => {
    expect(() => makeClient({ provider: 'gateway', baseUrl: 'https://gw.example.com/v1', gatewayModel: 'm' }, 'k')).not.toThrow();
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
    expect(call.temperature, 'a local model at its default temperature can break the JSON').toBe(0);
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

// Notification titles (notification rules spec 2): the same model, client and limits, with their own prompt.
describe('title', () => {
  const ok = (text: string) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  const input = { name: 'api-refactor', event: 'turn-finished' as const, text: 'All 214 tests pass and typecheck is clean.' };

  it('asks the local model with the title prompt, thinking off, and returns a grounded title', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok('{"type":"finished","title":"api-refactor finished: all 214 tests pass","subtitle":""}'));
    const { title } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any });
    expect(await title(input)).toEqual({ title: 'api-refactor finished: all 214 tests pass' });
    const call = fake.messages.create.mock.calls[0][0];
    expect(call.system).toBe(TITLE_SYSTEM);
    expect(call.messages).toEqual([{ role: 'user', content: titlePrompt(input) }]);
    expect(call.thinking).toEqual({ type: 'disabled' });
    expect(call.keep_alive).toBe('30m');
    expect(call.output_config.format.schema.properties.title).toEqual({ type: 'string' });
  });

  it("an unreadable or ungrounded title is null, and isn't held against ask detection; a failed call is", async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValueOnce(ok('It finished.')).mockResolvedValueOnce(ok('{"type":"finished","title":"api-refactor deployed it","subtitle":""}'));
    const { title, status } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any });
    expect(await title(input)).toBeNull();
    expect(await title(input)).toBeNull();
    expect(status()).toBe('model');
    fake.messages.create.mockRejectedValueOnce(new Error('connection refused'));
    expect(await title(input)).toBeNull();
    expect(status()).toBe('rules-only');
  });

  it('with no usable model it is null and never calls', async () => {
    const fake = makeFakeClient();
    const { title } = createClassifier({ provider: 'off' }, { client: fake as any });
    expect(await title(input)).toBeNull();
    expect(fake.messages.create).not.toHaveBeenCalled();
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

// Haiku 5.5 isn't on every account yet (a 404 on Bedrock in us-west-2, Task G1's spike): the classifier falls back
// to Haiku 4.5, keeps it, and tries 5.5 again once a day (spec 6.4.1). The errors are the SDK's own classes, as
// both @anthropic-ai/sdk and the Bedrock Mantle client (built on it) throw them.
describe('falling back to Haiku 4.5', () => {
  const ok = { content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }], stop_reason: 'end_turn' };
  const notFound = () =>
    APIError.generate(404, { type: 'error', error: { type: 'not_found_error', message: 'model does not exist' } }, undefined, new Headers());
  const DAY = 86_400_000;
  /** A fake provider without the 5.5 model (while `missing`), and the models asked for. */
  function provider() {
    const fake = makeFakeClient(), models: string[] = [];
    const state = { missing: true };
    fake.messages.create.mockImplementation(async (p: any) => {
      models.push(p.model);
      if (state.missing && p.model.includes('haiku-5-5')) throw notFound();
      return ok;
    });
    return { fake, models, state };
  }

  it('on a 404 for 5.5, answers the same call with 4.5 (no effort, which 4.5 refuses), and stays on 4.5', async () => {
    const { fake, models } = provider();
    const log = vi.fn();
    const { classify, status, model } = createClassifier({ provider: 'bedrock' }, { client: fake as any, now: () => 0, log });
    expect(await classify('Should I continue?')).toEqual({ isAsk: true, blocked: false, options: [] });
    expect(models).toEqual(['anthropic.claude-haiku-5-5', 'anthropic.claude-haiku-4-5']);
    const second = fake.messages.create.mock.calls[1][0];
    expect(second.output_config.effort).toBeUndefined();
    expect(second.output_config.format.type).toBe('json_schema');
    expect(status()).toBe('model');
    expect(model()).toBe('anthropic.claude-haiku-4-5');

    await classify('And now?');
    await classify('And now?');
    expect(models.slice(2)).toEqual(['anthropic.claude-haiku-4-5', 'anthropic.claude-haiku-4-5']);
    expect(log).toHaveBeenCalledTimes(1); // once, when the model changed
    expect(log.mock.calls[0][0]).toMatch(/anthropic\.claude-haiku-4-5/);
  });

  it('tries 5.5 again after 24 h, and moves up when it answers', async () => {
    const { fake, models, state } = provider();
    let t = 0;
    const log = vi.fn();
    const { classify, model } = createClassifier({ provider: 'bedrock' }, { client: fake as any, now: () => t, log });
    await classify('Should I continue?');
    t = DAY - 1;
    await classify('Should I continue?');
    expect(models.at(-1)).toBe('anthropic.claude-haiku-4-5');

    t = DAY; // a day on, still missing: one try, then 4.5 for another day
    models.length = 0;
    await classify('Should I continue?');
    expect(models).toEqual(['anthropic.claude-haiku-5-5', 'anthropic.claude-haiku-4-5']);
    t = 2 * DAY - 1;
    models.length = 0;
    await classify('Should I continue?');
    expect(models).toEqual(['anthropic.claude-haiku-4-5']);

    state.missing = false;
    t = 2 * DAY;
    models.length = 0;
    await classify('Should I continue?');
    await classify('Should I continue?');
    expect(models).toEqual(['anthropic.claude-haiku-5-5', 'anthropic.claude-haiku-5-5']);
    expect(model()).toBe('anthropic.claude-haiku-5-5');
    expect(log).toHaveBeenCalledTimes(2); // 4.5, then 5.5
  });

  it('the 4.5 retry gets a fresh 10 s, not what is left of the 5.5 call', async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFakeClient();
      const later = (ms: number, f: () => unknown) => new Promise((res, rej) => setTimeout(() => { try { res(f()); } catch (e) { rej(e); } }, ms));
      fake.messages.create
        .mockImplementationOnce(() => later(9_000, () => { throw notFound(); }))
        .mockImplementationOnce(() => later(9_000, () => ok));
      const { classify, model } = createClassifier({ provider: 'bedrock' }, { client: fake as any, log: () => {} });
      let result: unknown = 'pending';
      const done = classify('Should I continue?').then((r) => (result = r));
      await vi.advanceTimersByTimeAsync(18_000);
      await done;
      expect(result).toEqual({ isAsk: true, blocked: false, options: [] });
      expect(model()).toBe('anthropic.claude-haiku-4-5');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a 400 "invalid model identifier"', APIError.generate(400, { message: 'The provided model identifier is invalid.' }, undefined, new Headers())],
    ['a 403 about that model', APIError.generate(403, { message: "You don't have access to the model with the specified model ID." }, undefined, new Headers())]
  ])('falls back on %s', async (_, err) => {
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValueOnce(err).mockResolvedValueOnce(ok);
    const { classify, model } = createClassifier({ provider: 'bedrock' }, { client: fake as any, log: () => {} });
    expect(await classify('Should I continue?')).not.toBeNull();
    expect(model()).toBe('anthropic.claude-haiku-4-5');
  });

  it.each([
    ['a 403 for expired credentials', APIError.generate(403, { message: 'The security token included in the request is expired' }, undefined, new Headers())],
    ['a 400 about the request', APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: must be at least 1' } }, undefined, new Headers())],
    ['a 529', APIError.generate(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, undefined, new Headers())],
    ['a connection error', new Error('connect ECONNREFUSED')]
  ])('other errors keep the rules: no fallback on %s', async (_, err) => {
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValueOnce(err).mockResolvedValue(ok);
    const { classify, status } = createClassifier({ provider: 'bedrock' }, { client: fake as any, log: () => {} });
    expect(await classify('Should I continue?')).toBeNull();
    expect(status()).toBe('rules-only');
    expect(fake.messages.create).toHaveBeenCalledTimes(1);
    await classify('Should I continue?');
    expect(fake.messages.create.mock.calls[1][0].model).toBe('anthropic.claude-haiku-5-5');
  });

  it('4.5 failing too is an error: rules only', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValue(notFound());
    const { classify, status } = createClassifier({ provider: 'bedrock' }, { client: fake as any, log: () => {} });
    expect(await classify('Should I continue?')).toBeNull();
    expect(status()).toBe('rules-only');
  });

  it('a local model never falls back', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValue(notFound());
    const { classify } = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any, log: () => {} });
    expect(await classify('Should I continue?')).toBeNull();
    expect(fake.messages.create).toHaveBeenCalledTimes(1);
  });

  it('a new provider starts on 5.5 again', async () => {
    const { fake, models } = provider();
    let cfg: Settings['classifier'] = { provider: 'bedrock' };
    const { classify } = createClassifier(() => cfg, { client: fake as any, log: () => {} });
    await classify('Should I continue?');
    cfg = { provider: 'bedrock', region: 'us-east-1' };
    models.length = 0;
    await classify('Should I continue?');
    expect(models[0]).toBe('anthropic.claude-haiku-5-5');
  });
});

// A cold local model takes longer to load than a call may last (20.7 s for qwen3.6 q4 on Ollama 0.40.18, against the
// 10 s timeout), and a call that times out never let it finish loading: docs/designs/2026-12-01-ask-model-final-say.md.
// MOCK: a stub HTTP server on a random port stands in for Ollama's /api/generate; `fake` stands in for its Messages API.
describe('ollama warm-up and keep_alive', () => {
  const ok = { content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }], stop_reason: 'end_turn' };
  let server: import('node:http').Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((r) => (server ? server.close(r) : r(null)));
    server = undefined;
  });

  /** Ollama's /api/generate: records each body, and answers only when `release()` is called (or never). */
  async function stubOllama() {
    const http = await import('node:http');
    const bodies: any[] = [];
    let waiting: (() => void)[] = [];
    server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        bodies.push({ url: req.url, ...JSON.parse(b || '{}') });
        waiting.push(() => res.end('{"done":true,"done_reason":"load"}'));
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const release = () => {
      for (const w of waiting) w();
      waiting = [];
    };
    return { url, bodies, release };
  }
  const until = async (f: () => boolean) => {
    for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(f()).toBe(true);
  };

  it('warm() loads the model once per setup with keep_alive 30m, and again when the model changes', async () => {
    const o = await stubOllama();
    let cfg: Settings['classifier'] = { provider: 'ollama', model: 'qwen3' };
    const c = createClassifier(() => cfg, { client: makeFakeClient() as any, ollamaUrl: o.url });
    c.warm();
    c.warm();
    await until(() => o.bodies.length === 1);
    expect(o.bodies[0]).toEqual({ url: '/api/generate', model: 'qwen3', keep_alive: '30m' });
    o.release();
    cfg = { provider: 'ollama', model: 'gemma4:26b-a4b', keepAlive: '2h' };
    c.warm();
    await until(() => o.bodies.length === 2);
    expect(o.bodies[1]).toEqual({ url: '/api/generate', model: 'gemma4:26b-a4b', keep_alive: '2h' });
  });

  it('warm() does nothing for another provider or with no local model', async () => {
    const o = await stubOllama();
    for (const cfg of [{ provider: 'ollama' }, { provider: 'bedrock' }, { provider: 'off' }, { provider: 'gateway', baseUrl: 'http://x', gatewayModel: 'm' }] as Settings['classifier'][])
      createClassifier(cfg, { client: makeFakeClient() as any, ollamaUrl: o.url }).warm();
    await new Promise((r) => setTimeout(r, 50));
    expect(o.bodies).toEqual([]);
  });

  it('while the warm-up is under way, calls fall to the rules without asking, and the status is rules only', async () => {
    const o = await stubOllama();
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok);
    const c = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any, ollamaUrl: o.url });
    c.warm();
    await until(() => o.bodies.length === 1);
    expect(await c.classify('Should I continue?')).toBeNull();
    expect(fake.messages.create).not.toHaveBeenCalled();
    expect(c.status()).toBe('rules-only');
    o.release();
    await until(() => c.status() === 'model');
    expect(await c.classify('Should I continue?')).toEqual({ isAsk: true, blocked: false, options: [] });
  });

  it('a warm-up that never answers gives up after its own long timeout, and calls go to the model again', async () => {
    const o = await stubOllama();
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok);
    const c = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any, ollamaUrl: o.url, warmMs: 100 });
    c.warm();
    await until(() => o.bodies.length === 1);
    expect(await c.classify('Should I continue?')).toBeNull();
    await new Promise((r) => setTimeout(r, 150));
    expect(c.status()).toBe('rules-only'); // the warm-up failed
    expect(await c.classify('Should I continue?')).not.toBeNull();
    expect(c.status()).toBe('model');
  });

  it('a call that times out (the model unloaded, or still loading) starts a warm-up; calls meanwhile fall to the rules', async () => {
    const o = await stubOllama();
    const fake = makeFakeClient();
    fake.messages.create.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(ok);
    const c = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any, ollamaUrl: o.url, timeoutMs: 30 });
    expect(await c.classify('Should I continue?')).toBeNull();
    await until(() => o.bodies.length === 1);
    expect(await c.classify('Should I continue?')).toBeNull();
    expect(fake.messages.create).toHaveBeenCalledTimes(1);
    o.release();
    await until(() => c.status() === 'model');
    expect(await c.classify('Should I continue?')).not.toBeNull();
  });

  it('a call that fails for another reason starts no warm-up', async () => {
    const o = await stubOllama();
    const fake = makeFakeClient();
    fake.messages.create.mockRejectedValue(new Error('connection refused'));
    const c = createClassifier({ provider: 'ollama', model: 'qwen3' }, { client: fake as any, ollamaUrl: o.url });
    expect(await c.classify('Should I continue?')).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(o.bodies).toEqual([]);
  });

  it('classifier.keepAlive goes with each call (30m unset); a value Ollama would refuse, or -1, is 30m', async () => {
    const fake = makeFakeClient();
    fake.messages.create.mockResolvedValue(ok);
    const sent = async (keepAlive?: string) => {
      fake.messages.create.mockClear();
      await createClassifier({ provider: 'ollama', model: 'qwen3', ...(keepAlive !== undefined && { keepAlive }) }, { client: fake as any }).classify('Should I continue?');
      return fake.messages.create.mock.calls[0][0].keep_alive;
    };
    expect(await sent()).toBe('30m');
    expect(await sent('2h')).toBe('2h');
    expect(await sent(' 45m ')).toBe('45m');
    expect(await sent('600')).toBe('600');
    for (const bad of ['-1', 'forever', '', '-5m']) expect(await sent(bad), bad).toBe('30m');
    fake.messages.create.mockClear();
    await createClassifier({ provider: 'gateway', baseUrl: 'http://x', gatewayModel: 'm' }, { client: fake as any }).classify('Should I continue?');
    expect(fake.messages.create.mock.calls[0][0]).not.toHaveProperty('keep_alive');
  });
});

// aws spec 3.4: an expired AWS sign-in is named, told once, and cleared by reset() or by an answer.
describe('Bedrock sign-in expiry', () => {
  const ok = { content: [{ type: 'text', text: '{"is_ask":true,"blocked":false,"options":[]}' }], stop_reason: 'end_turn' };
  const expired = new Error("The SSO session associated with this profile has expired. To refresh this SSO session run 'aws sso login' with the corresponding profile.");
  const cfg: Settings['classifier'] = { provider: 'bedrock', region: 'us-west-2', profile: 'bedrock' };
  beforeEach(() => vi.stubEnv('SWITCHBOARD_CLAUDE_SETTINGS', path.join(os.tmpdir(), 'sb-no-such-settings.json')));
  afterAll(() => vi.unstubAllEnvs());

  it('marks the profile expired and calls onSignInNeeded once', async () => {
    const client = makeFakeClient(), told: string[] = [];
    client.messages.create.mockRejectedValue(expired);
    const c = createClassifier(cfg, { client: client as any, onSignInNeeded: (p) => told.push(p) });
    await c.classify('one');
    await c.classify('two');
    expect(c.auth()).toEqual({ using: 'profile', profile: 'bedrock', fromClaude: false, expired: true });
    expect(told).toEqual(['bedrock']);
  });

  it('another error is not a sign-in', async () => {
    const client = makeFakeClient();
    client.messages.create.mockRejectedValue(new Error('Throttling'));
    const c = createClassifier(cfg, { client: client as any, onSignInNeeded: () => { throw new Error('not this'); } });
    await c.classify('one');
    expect(c.auth()).toEqual({ using: 'profile', profile: 'bedrock', fromClaude: false });
  });

  it('reset() clears it and the failure, and an answer clears it too', async () => {
    const client = makeFakeClient(), told: string[] = [];
    client.messages.create.mockRejectedValueOnce(expired).mockResolvedValue(ok);
    const c = createClassifier(cfg, { client: client as any, onSignInNeeded: (p) => told.push(p) });
    await c.classify('one');
    expect(c.status()).toBe('rules-only');
    c.reset();
    expect(c.status()).toBe('model');
    expect(c.auth()).not.toHaveProperty('expired');
    client.messages.create.mockRejectedValueOnce(expired);
    await c.classify('two'); // a new outage: told again
    await c.classify('three');
    expect(c.auth()).not.toHaveProperty('expired');
    expect(told).toEqual(['bedrock', 'bedrock']);
  });
});
