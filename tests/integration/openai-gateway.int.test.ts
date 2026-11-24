// The OpenAI-compatible gateway (spec 6.4.1) against a real server: ollama/ollama in Testcontainers, pinned (the
// 0.40.17 tag, or else the 0.32.14 image by digest, whichever Docker has), serving /v1/chat/completions, with qwen3:0.6b (small) inside it. The models
// live in a named Docker volume, so only the first run downloads them. The classifier builds its own client
// (makeClient), so the real fetch, URL joining, bearer key and JSON-schema output all run. The text is synthetic.
// It runs in its own gate step (int-model, after the other integration files; see vitest.int.config.ts), with the
// model loaded once in beforeAll and kept loaded, and 5 minutes a test: CPU inference on a busy Mac is slow.
// Without Docker it skips, saying so.
// MOCK: when neither pinned image is in Docker's cache (Docker Hub unreachable), a node:http stub on 127.0.0.1 stands
// in, answering /v1/chat/completions with a fixed verdict, and 404 for any other model. It says so on the console.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { createClassifier } from '../../src/main/asks/classifier';
import { openAiCompatible } from '../../src/main/asks/openai-compatible';

/** Never `latest`: a tag that moves. The digest is Ollama 0.32.14, for a Mac that can't reach Docker Hub for 0.40.17. */
const IMAGES = ['ollama/ollama:0.40.17', 'ollama/ollama@sha256:9d30908e41144b1f1da89b9d8e33c07e4aeb43ff41a8660241b1686e2cc330ad'];
const MODEL = 'qwen3:0.6b';
// llama.cpp starts a thread per core and spins them; with the other suites holding the cores, two of these containers
// took the Docker VM's 18 CPUs (load 320) and a one-token reply took minutes. So the container gets THREADS CPUs, one
// request at a time, and serves a copy of the model that runs THREADS threads.
const GATE_MODEL = 'sb-gate-qwen3:0.6b', THREADS = 4;
const SCHEMA = {
  type: 'object',
  properties: { is_ask: { type: 'boolean' }, blocked: { type: 'boolean' }, options: { type: 'array', items: { type: 'string' } } },
  required: ['is_ask', 'blocked', 'options'],
  additionalProperties: false
};

let c: StartedTestContainer | undefined, stub: http.Server | undefined, base: string;
let served = MODEL; // what the requests name: GATE_MODEL in the container, MODEL on the stub
const auth: (string | undefined)[] = []; // what the stub was sent as Authorization

const cached = (image: string) => {
  try {
    execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const dockerUp = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
})();
const IMAGE = dockerUp ? IMAGES.find(cached) : undefined;
const MODEL_MS = 300_000; // a test, and the classifier's own timeout within it, on a CPU model in Docker under load
const SKIP = dockerUp ? '' : 'skipped: Docker is not available';
if (SKIP) process.stderr.write(`openai-gateway: ${SKIP}\n`);

async function startStub(): Promise<string> {
  stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      auth.push(req.headers.authorization);
      const body = JSON.parse(raw || '{}');
      if (req.url !== '/v1/chat/completions' || body.model !== MODEL) return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"model not found"}}');
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"is_ask":true,"blocked":false,"options":["staging","production"]}' }, finish_reason: 'stop' }] })
      );
    });
  });
  await new Promise<void>((r) => stub!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`;
}

describe.skipIf(!!SKIP)(SKIP || 'OpenAI-compatible gateway on Ollama', () => {
  beforeAll(async () => {
    if (IMAGE) {
      c = await new GenericContainer(IMAGE)
        .withExposedPorts(11434)
        .withEnvironment({ OLLAMA_KEEP_ALIVE: '-1', OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1' }) // loaded once, kept through the retries
        .withResourcesQuota({ cpu: THREADS })
        .withBindMounts([{ source: 'sb-insights-ollama-models', target: '/root/.ollama' }]) // shared with the insights test
        .withWaitStrategy(Wait.forHttp('/api/version', 11434))
        .start();
      const have = await c.exec(['ollama', 'list']); // pull only what the volume lacks: no registry call otherwise
      const pull = have.output.includes(MODEL) ? have : await c.exec(['ollama', 'pull', MODEL]);
      if (pull.exitCode !== 0) throw new Error(`ollama pull ${MODEL} failed: ${pull.output.slice(-500)}`);
      const made = await c.exec(['sh', '-c', `printf 'FROM ${MODEL}\\nPARAMETER num_thread ${THREADS}\\n' > /tmp/Modelfile && ollama create ${GATE_MODEL} -f /tmp/Modelfile`]);
      if (made.exitCode !== 0) throw new Error(`ollama create ${GATE_MODEL} failed: ${made.output.slice(-500)}`);
      served = GATE_MODEL;
      base = `http://127.0.0.1:${c.getMappedPort(11434)}/v1`;
      // Load the model now, so no test pays for it.
      const t0 = performance.now();
      await openAiCompatible(base).messages.create({ model: served, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] });
      process.stderr.write(`openai-gateway: ${served} (${THREADS} threads) loaded in ${Math.round(performance.now() - t0)} ms\n`);
    } else {
      console.warn(`openai-gateway: none of ${IMAGES.join(', ')} is in Docker's cache; using a stub HTTP server instead of Ollama (MOCK)`);
      base = await startStub();
    }
  }, 900_000);

  afterAll(async () => {
    await c?.stop().catch(() => {});
    if (stub?.listening) await new Promise((r) => stub!.close(r));
  });

  test('structured output: the reply is JSON that fits the verdict schema', async () => {
    const r = await openAiCompatible(base).messages.create({
      model: served,
      max_tokens: 256,
      system: 'Classify the message. Reply with JSON only.',
      messages: [{ role: 'user', content: 'Should I merge the pull request now?' }],
      output_config: { format: { type: 'json_schema', schema: SCHEMA } }
    });
    const v = JSON.parse(r.content[0].text);
    expect(typeof v.is_ask).toBe('boolean');
    expect(typeof v.blocked).toBe('boolean');
    expect(Array.isArray(v.options)).toBe(true);
  }, MODEL_MS);

  test('the classifier answers through the gateway with its own client, key and model', async () => {
    const cfg = { provider: 'gateway' as const, baseUrl: `${base}/`, gatewayModel: served }; // a trailing slash is fine
    const { classify, status, model } = createClassifier(cfg, { log: () => {}, secrets: { get: () => 'sk-gateway-test' }, timeoutMs: MODEL_MS - 10_000 }); // a CPU model in Docker on a busy Mac takes longer than the app's 10 s
    expect(status()).toBe('model');
    const v = await classify('I can deploy this to staging or to production. Which one do you want?');
    expect(v, 'the gateway call failed').not.toBeNull();
    expect(typeof v!.isAsk).toBe('boolean');
    expect(typeof v!.blocked).toBe('boolean');
    expect(Array.isArray(v!.options)).toBe(true);
    expect(status()).toBe('model');
    expect(model()).toBe(served);
    if (stub) expect(auth.at(-1)).toBe('Bearer sk-gateway-test');
    process.stderr.write(`openai-gateway: ${c ? IMAGE : 'stub'} said ${JSON.stringify(v)}\n`);
  }, MODEL_MS);

  test('a model the gateway lacks is an error: rules only, until the setup changes', async () => {
    let cfg = { provider: 'gateway' as const, baseUrl: base, gatewayModel: 'no-such-model:1b' };
    const { classify, status } = createClassifier(() => cfg, { log: () => {} });
    expect(await classify('Should I continue with the deployment?')).toBeNull();
    expect(status()).toBe('rules-only');
    cfg = { ...cfg, gatewayModel: served };
    expect(status()).toBe('model');
  }, MODEL_MS);
});
