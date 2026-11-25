// The OpenAI-compatible gateway client (spec 6.4.1): the classifier's Messages-style call, made as a
// `/chat/completions` request. A node:http server on 127.0.0.1 answers, so real fetch makes real requests; the
// integration test (tests/integration/openai-gateway.int.test.ts) runs it against Ollama.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chatUrl, openAiCompatible } from '../../../src/main/asks/openai-compatible';

type Seen = { url: string; auth?: string; body: any };
let server: http.Server, base: string;
let seen: Seen[] = [];
let answer: (body: any, n: number) => { status: number; json: unknown } = () => ({ status: 200, json: {} });

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, body });
      const a = answer(body, seen.length);
      res.writeHead(a.status, { 'content-type': 'application/json' }).end(JSON.stringify(a.json));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`;
});
afterAll(() => new Promise((r) => server.close(r)));
afterEach(() => {
  seen = [];
});

const reply = (content: string, finish = 'stop') => ({ status: 200, json: { choices: [{ message: { role: 'assistant', content }, finish_reason: finish }] } });
const SCHEMA = { type: 'object', properties: { is_ask: { type: 'boolean' } }, required: ['is_ask'], additionalProperties: false };
const params = { model: 'm1', max_tokens: 256, temperature: 0, system: 'Classify.', messages: [{ role: 'user', content: 'Ship it?' }], output_config: { format: { type: 'json_schema', schema: SCHEMA } } };

describe('openAiCompatible', () => {
  it('posts a chat completion with the system prompt, the key, a JSON schema and no reasoning, and answers like the Messages API', async () => {
    answer = () => reply('{"is_ask":true}');
    const r = await openAiCompatible(base, 'sk-1').messages.create(params);
    expect(r).toEqual({ content: [{ type: 'text', text: '{"is_ask":true}' }], stop_reason: 'end_turn' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('/v1/chat/completions'); // one slash, whatever the base ends with
    expect(seen[0]!.auth).toBe('Bearer sk-1');
    expect(seen[0]!.body).toEqual({
      model: 'm1',
      max_tokens: 256,
      messages: [{ role: 'system', content: 'Classify.' }, { role: 'user', content: 'Ship it?' }],
      temperature: 0,
      reasoning_effort: 'none',
      response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema: SCHEMA } }
    });
  });

  it('sends no Authorization without a key (a local server needs none)', async () => {
    answer = () => reply('{}');
    await openAiCompatible(base).messages.create(params);
    expect(seen[0]!.auth).toBeUndefined();
  });

  // OpenAI's reasoning models take no temperature but 1, so it goes with the extras.
  it.each(['response_format', 'reasoning_effort', 'temperature'])('a server that refuses %s gets the call again without the extras, and from then on', async (refused) => {
    answer = (body) => (refused in body ? { status: 400, json: { error: { message: `${refused} is not supported` } } } : reply('{"is_ask":false}'));
    const client = openAiCompatible(base, 'k');
    expect((await client.messages.create(params)).content[0].text).toBe('{"is_ask":false}');
    await client.messages.create(params);
    expect(seen.map((s) => [!!s.body.response_format, !!s.body.reasoning_effort, 'temperature' in s.body])).toEqual([[true, true, true], [false, false, false], [false, false, false]]);
  });

  it('a content filter is a refusal; other failures throw with the status, never the key', async () => {
    answer = () => reply('', 'content_filter');
    expect((await openAiCompatible(base, 'k').messages.create(params)).stop_reason).toBe('refusal');
    answer = () => ({ status: 401, json: { error: { message: 'bad key' } } });
    await expect(openAiCompatible(base, 'sk-secret').messages.create({ ...params, output_config: undefined })).rejects.toThrow(/401/);
    await expect(openAiCompatible(base, 'sk-secret').messages.create({ ...params, output_config: undefined })).rejects.not.toThrow(/sk-secret/);
  });

  it('a key the server echoes back in an error is taken out of the thrown message', async () => {
    const key = 'sk-echoed-' + 'x'.repeat(290); // long enough to straddle the 300-character cut
    answer = () => ({ status: 400, json: { error: { message: `bad header Authorization: Bearer ${key}` } } });
    const err = await openAiCompatible(base, key).messages.create({ ...params, output_config: undefined }).catch((e: Error) => e);
    expect(String(err)).toMatch(/400/);
    expect(String(err)).not.toContain('sk-echoed');
  });

  it('a bare origin gets /v1; a base with a path is used as given', async () => {
    answer = () => reply('{}');
    await openAiCompatible(base.replace(/\/v1\/$/, '')).messages.create(params);
    expect(seen[0]!.url).toBe('/v1/chat/completions');
    expect(chatUrl(' https://gw.example.com/ ')).toBe('https://gw.example.com/v1/chat/completions');
    expect(chatUrl('https://gw.example.com/v1')).toBe('https://gw.example.com/v1/chat/completions');
    expect(chatUrl('https://gw.example.com/openai//')).toBe('https://gw.example.com/openai/chat/completions');
    expect(chatUrl('https://gw.example.com/v1?api-version=1')).toBe('https://gw.example.com/v1/chat/completions?api-version=1');
  });

  it('stops when the signal aborts', async () => {
    answer = () => reply('{}');
    const ac = new AbortController();
    ac.abort();
    await expect(openAiCompatible(base).messages.create(params, { signal: ac.signal })).rejects.toThrow();
  });
});
