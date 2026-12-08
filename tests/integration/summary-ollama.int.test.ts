// Summarize (main spec, "Summarize") against a real Ollama: the int-model step's shared container (./ollama-container.ts,
// qwen3:0.6b). A 0.6b model's wording isn't stable, so only the contract is checked: the summary comes back through
// Ollama's Messages API as non-empty text with no <think> block, with the counts it covered, and a second call is the
// kept one. An Ollama that isn't there says so in one line. Skipped, and it says so, without a pinned image in Docker.
import { afterAll, beforeAll, expect, test } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { StartedTestContainer } from 'testcontainers';
import { GATE_MODEL, OLLAMA_IMAGE, OLLAMA_IMAGES, startOllama } from './ollama-container';
import { createClassifier, type MessagesClient } from '../../src/main/asks/classifier';
import { Summaries } from '../../src/main/summary';
import type { Settings, ThreadItem } from '../../src/shared/types';

let c: StartedTestContainer | undefined, base: string;
const items: ThreadItem[] = [
  { id: 'u1', sessionId: 's', kind: 'user', ts: 1, text: 'Add a dark mode toggle to the settings page.' },
  { id: 't1', sessionId: 's', kind: 'tools', ts: 2, text: 'Ran 3 tools: Read, Edit ×2' },
  { id: 'a1', sessionId: 's', kind: 'agent', ts: 3, text: 'The toggle is in and its tests pass. Should it follow the system setting by default, yes or no?' }
];
const summaries = (client: MessagesClient, cfg: Settings['classifier']) => {
  const k = createClassifier(cfg, { client, log: () => {} });
  return new Summaries({ thread: () => ({ items, total: 2 }), cfg: () => cfg, model: () => undefined, generate: k.generate, now: Date.now });
};

beforeAll(async () => {
  if (!OLLAMA_IMAGE) return void process.stderr.write(`summary-ollama: skipped, none of ${OLLAMA_IMAGES.join(', ')} is in Docker\n`);
  ({ c, base } = await startOllama());
});
afterAll(async () => {
  if (c) await c.stop();
});

test.skipIf(!OLLAMA_IMAGE)('a real local model summarizes the thread, and the second call is the kept summary', async () => {
  const s = summaries(new Anthropic({ baseURL: base, apiKey: 'ollama', maxRetries: 0 }) as unknown as MessagesClient, { provider: 'ollama', model: GATE_MODEL });
  const r = await s.summarize('s');
  process.stderr.write(`summary-ollama: ${JSON.stringify(r).slice(0, 400)}\n`);
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.text.length).toBeGreaterThan(0);
  expect(r.text).not.toContain('<think>');
  expect(r).toMatchObject({ count: 2, omitted: 0, lastTs: 3 });
  expect(await s.summarize('s')).toBe(r);
});

test("an Ollama that isn't running says so", async () => {
  const s = summaries(new Anthropic({ baseURL: 'http://127.0.0.1:9', apiKey: 'ollama', maxRetries: 0 }) as unknown as MessagesClient, { provider: 'ollama', model: 'qwen3' });
  expect(await s.summarize('s')).toEqual({ ok: false, reason: "Ollama isn't running" });
});
