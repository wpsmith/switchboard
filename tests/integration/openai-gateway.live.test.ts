// The OpenAI-compatible gateway against a real LiteLLM endpoint: `npm run test:live`, never in `npm test` or test:int.
// It runs only with LITELLM_API_URL, LITELLM_SPARKAI_KEY and LITELLM_SPARKAI_MODEL set, and builds the classifier as
// the app does (provider 'gateway', the key from Secrets, the app's 10 s timeout). The key is never printed: every
// line this file writes, and every assertion message, goes through `redact`, and the HTTP log below keeps no headers.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createClassifier } from '../../src/main/asks/classifier';

const NEEDS = ['LITELLM_API_URL', 'LITELLM_SPARKAI_KEY', 'LITELLM_SPARKAI_MODEL'] as const;
const missing = NEEDS.filter((n) => !process.env[n]);
const [URL_, KEY, MODEL] = NEEDS.map((n) => process.env[n]?.trim() ?? '');
const redact = (s: string) => (KEY ? s.split(KEY).join('[key]') : s);
const say = (s: string) => process.stderr.write(redact(`openai-gateway.live: ${s}\n`));

/** What went over the wire, per HTTP request: status, time, and whether the schema and reasoning_effort went too. */
type Sent = { status: number | string; ms: number; extras: boolean; error?: string };
let sent: Sent[] = [];
const realFetch = globalThis.fetch;

beforeAll(() => {
  globalThis.fetch = async (input, init) => {
    const extras = typeof init?.body === 'string' && init.body.includes('"reasoning_effort"');
    const t0 = performance.now();
    try {
      const res = await realFetch(input, init);
      const error = res.ok ? undefined : redact((await res.clone().text().catch(() => '')).slice(0, 300));
      sent.push({ status: res.status, ms: Math.round(performance.now() - t0), extras, error });
      return res;
    } catch (e) {
      sent.push({ status: 'network', ms: Math.round(performance.now() - t0), extras, error: redact(String(e)) });
      throw e;
    }
  };
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const classifier = (baseUrl: string) =>
  createClassifier({ provider: 'gateway', baseUrl, gatewayModel: MODEL }, { log: () => {}, secrets: { get: (n) => (n === 'gateway' ? KEY : undefined) } });

/** Classify once, saying how long it took and what went over the wire; a null verdict fails with that log. */
async function verdict(classify: ReturnType<typeof classifier>['classify'], text: string) {
  sent = [];
  const t0 = performance.now();
  const v = await classify(text);
  const ms = Math.round(performance.now() - t0);
  const wire = sent.map((s) => `HTTP ${s.status} in ${s.ms} ms${s.extras ? ' (schema + reasoning_effort)' : ' (plain retry)'}${s.error ? `: ${s.error}` : ''}`).join('; ');
  say(`"${text}" -> ${JSON.stringify(v)} in ${ms} ms [${wire}]`);
  expect(v, redact(`no verdict for "${text}": ${wire || 'no request was made'}`)).not.toBeNull();
  return v!;
}

const SKIP = missing.length ? `skipped: ${missing.join(', ')} not set` : '';
if (SKIP) say(SKIP);

describe.skipIf(!!SKIP)(SKIP || 'live OpenAI-compatible gateway', () => {
  test('flags the asks and not the rest, within the app timeout', async () => {
    const { classify, status, model } = classifier(URL_);
    expect(status()).toBe('model');
    for (const ask of ['Should I use 2525 or 1025 for SMTP?', 'Can you approve the migration?']) expect((await verdict(classify, ask)).isAsk, ask).toBe(true);
    for (const done of ['Done. Tests pass.', 'Pushed the branch.']) expect((await verdict(classify, done)).isAsk, done).toBe(false);
    expect(status()).toBe('model');
    expect(model()).toBe(MODEL);
  }, 120_000);

  // The other way to write the same base URL: with /v1 when it was given without, and the bare origin when with.
  const u = new URL(URL_ || 'http://x'), path = u.pathname.replace(/\/+$/, '');
  test.skipIf(path !== '' && path !== '/v1')('the base URL answers with and without /v1', async () => {
    const other = `${u.origin}${path ? '' : '/v1'}`;
    say(`also trying the base URL ${path ? 'without' : 'with'} /v1`);
    expect((await verdict(classifier(other).classify, 'Can you approve the migration?')).isAsk).toBe(true);
  }, 60_000);
});
