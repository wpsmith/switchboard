// Notification titles (notification rules spec 2) against a real Ollama: the int-model step's shared container
// (./ollama-container.ts, qwen3:0.6b). A 0.6b model's wording isn't stable, so only the contract is checked: the
// title call goes through Ollama's Messages API and answers a grounded title that starts with the agent's name, or
// null; it never throws, and a junk title never costs ask detection its model.
// Skipped, and it says so, when neither pinned image is in Docker's cache or there's no Docker.
import { afterAll, beforeAll, expect, test } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { StartedTestContainer } from 'testcontainers';
import { GATE_MODEL, OLLAMA_IMAGE, OLLAMA_IMAGES, startOllama } from './ollama-container';
import { createClassifier, type MessagesClient } from '../../src/main/asks/classifier';
import { grounded } from '../../src/main/notify/titles';

let c: StartedTestContainer | undefined, base: string;

beforeAll(async () => {
  if (!OLLAMA_IMAGE) return void process.stderr.write(`titles-ollama: skipped, none of ${OLLAMA_IMAGES.join(', ')} is in Docker\n`);
  ({ c, base } = await startOllama());
});
afterAll(async () => {
  if (c) await c.stop();
});

test.skipIf(!OLLAMA_IMAGE)('the title call answers a grounded title that starts with the name, or null, and keeps the model in force', async () => {
  const client = new Anthropic({ baseURL: base, apiKey: 'ollama', maxRetries: 0 }) as unknown as MessagesClient;
  const k = createClassifier({ provider: 'ollama', model: GATE_MODEL }, { client, ollamaUrl: base, log: () => {}, timeoutMs: 120_000 });
  const text = 'Split the router into routes, handlers and middleware. All 214 tests pass and typecheck is clean.';
  const t = await k.title({ name: 'api-refactor', event: 'turn-finished', text });
  process.stderr.write(`titles-ollama: ${JSON.stringify(t)}\n`);
  if (t) {
    expect(t.title.startsWith('api-refactor')).toBe(true);
    expect(t.title.length).toBeLessThanOrEqual(70);
    expect(grounded(t.title, text, 'api-refactor')).toBe(true);
    if (t.event) expect(['failed', 'info']).toContain(t.event);
  }
  expect(k.status()).toBe('model');
});
