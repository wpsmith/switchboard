// The ask classifier's warm-up and keep_alive against a real Ollama: the int-model step's shared container
// (./ollama-container.ts: the pinned image Docker has, 4 CPUs, qwen3:0.6b as a 4-thread copy). The container keeps
// models loaded for good by default (OLLAMA_KEEP_ALIVE=-1), so an expiry of about 7 minutes after a call shows the
// call's own keep_alive was honoured. No settings file or transcript is read.
// Skipped, and it says so, when neither pinned image is in Docker's cache or there's no Docker: a stub couldn't show
// whether Ollama loads the model or honours keep_alive.
import { afterAll, beforeAll, expect, test } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { StartedTestContainer } from 'testcontainers';
import { GATE_MODEL, OLLAMA_IMAGE, OLLAMA_IMAGES, startOllama } from './ollama-container';
import { createClassifier, type MessagesClient } from '../../src/main/asks/classifier';

let c: StartedTestContainer | undefined, base: string;

beforeAll(async () => {
  if (!OLLAMA_IMAGE) return void process.stderr.write(`classifier-ollama: skipped, none of ${OLLAMA_IMAGES.join(', ')} is in Docker\n`);
  ({ c, base } = await startOllama());
});
afterAll(async () => {
  if (c) await c.stop();
});

/** When Ollama unloads GATE_MODEL, in ms from now; null when it isn't loaded. */
async function expiresIn(): Promise<number | null> {
  const ps = await (await fetch(`${base}/api/ps`)).json();
  const m = ps.models?.find((x: { name: string }) => x.name.startsWith(GATE_MODEL));
  return m ? Date.parse(m.expires_at) - Date.now() : null;
}
const until = async (f: () => Promise<boolean> | boolean, ms: number) => {
  for (const end = Date.now() + ms; !(await f()) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 200));
  expect(await f()).toBe(true);
};

test.skipIf(!OLLAMA_IMAGE)('warm() loads a cold model with keep_alive, rules only until then, and each call keeps it loaded', async () => {
  // Cold: unload the model startOllama loaded.
  await (await fetch(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model: GATE_MODEL, keep_alive: 0 }) })).text();
  await until(async () => (await expiresIn()) === null, 30_000);

  const cfg = { provider: 'ollama' as const, model: GATE_MODEL, keepAlive: '7m' };
  const client = new Anthropic({ baseURL: base, apiKey: 'ollama', maxRetries: 0 }) as unknown as MessagesClient;
  const k = createClassifier(cfg, { client, ollamaUrl: base, log: () => {}, timeoutMs: 120_000 });
  k.warm();
  expect(k.status()).toBe('rules-only'); // loading: calls fall to the rules
  expect(await k.classify('Should I deploy to staging or production first?')).toBeNull();
  await until(() => k.status() === 'model', 90_000);
  const warmed = await expiresIn();
  expect(warmed).toBeGreaterThan(6 * 60_000);
  expect(warmed).toBeLessThan(8 * 60_000);

  // A call through the Messages API sends the same keep_alive, so the model isn't left loaded for good.
  await k.classify('Should I deploy to staging or production first?'); // a 0.6b model's verdict isn't stable: not checked
  const after = await expiresIn();
  process.stderr.write(`classifier-ollama: after the warm-up ${Math.round(warmed! / 1000)} s left, after a call ${after === null ? 'unloaded' : `${Math.round(after / 1000)} s`}\n`);
  expect(after).toBeGreaterThan(6 * 60_000);
  expect(after).toBeLessThan(8 * 60_000);
});
