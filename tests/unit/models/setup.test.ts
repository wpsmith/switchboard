// LocalModels: the setup state Core serves, a pull that becomes the model, Cancel, and "Open Ollama" (Task G1).
// MOCK: a stub HTTP server on a random port stands in for Ollama; `run` is a fake that records the command.
import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { LocalModels } from '../../../src/main/models/setup';
import type { Settings } from '../../../src/shared/types';
import { recommendedModel } from '../../../src/shared/defaults';

let server: http.Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
});

/** Ollama with `have` models; /api/pull streams half, then holds until `finish()`. */
async function ollama(have: string[]) {
  let finish!: () => void;
  const held = new Promise<void>((r) => (finish = r));
  server = http.createServer((req, res) => {
    if (req.url === '/api/version') return void res.end('{"version":"0.40.17"}');
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: have.map((name) => ({ name })) }));
    req.resume();
    res.writeHead(200).write('{"status":"pulling a","digest":"sha256:a","total":100,"completed":50}\n');
    void held.then(() => {
      have.push('hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M');
      res.end('{"status":"success"}\n');
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, finish };
}

function make(url: string, cfg: Settings['classifier'], probeAlways?: () => boolean) {
  const ran: string[][] = [];
  const m = new LocalModels({
    cfg: () => cfg,
    probeAlways,
    save: (model) => (cfg = { ...cfg, model }),
    run: async (argv) => (ran.push(argv), { code: 0, stdout: '', stderr: '' }),
    ollamaUrl: url,
    installed: () => true,
    memory: () => 16 * 2 ** 30
  });
  let changes = 0;
  m.onChange(() => changes++);
  return { m, ran, cfg: () => cfg, changes: () => changes };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(f()).toBe(true);
};

describe('LocalModels', () => {
  it('shows nothing and is not rules only for another provider', async () => {
    const { url } = await ollama([]);
    const { m } = make(url, { provider: 'bedrock' });
    await m.check();
    expect(m.view()).toBeUndefined();
    expect(m.rulesOnly()).toBe(false);
  });

  // Spec 6.4.1: while the provider is chosen automatically, Ollama is checked whatever is in force, as it comes first.
  it('with probeAlways, checks Ollama under another provider and says what it found, but shows no setup', async () => {
    const { url } = await ollama(['qwen3:latest']);
    const auto = make(url, { provider: 'gateway' }, () => true).m;
    expect(auto.probed()).toBeNull();
    await auto.check();
    expect(auto.probed()).toBe('no-model');
    expect(auto.view()).toBeUndefined();
    expect(auto.rulesOnly()).toBe(false);
    const chosen = make(url, { provider: 'off' }, () => false).m;
    await chosen.check();
    expect(chosen.probed()).toBeNull(); // an explicit choice: Ollama isn't checked
    expect(chosen.view()).toBeUndefined();
  });

  // The user's ask: don't assume Ollama is installed; a first launch says to set it up and add a model.
  it('chosen automatically with nothing available (off), shows the setup, and is not rules only for it', async () => {
    const nothing = make('http://127.0.0.1:9', { provider: 'off' }, () => true).m;
    await nothing.check();
    expect(nothing.view()?.state).toMatch(/^not-(installed|running)$/);
    expect(nothing.rulesOnly()).toBe(false);
  });

  it("suggests the model for this Mac's memory, and never sets it", async () => {
    const { url } = await ollama([]);
    let cfg: Settings['classifier'] = { provider: 'ollama' };
    const m = new LocalModels({ cfg: () => cfg, save: (model) => (cfg = { ...cfg, model }), run: async () => ({ code: 0, stdout: '', stderr: '' }), ollamaUrl: url, installed: () => true, memory: () => 64 * 2 ** 30 });
    await m.check();
    expect(m.view()?.recommended).toEqual({ model: 'qwen3.6:35b-a3b-q4_K_M', reason: expect.stringMatching(/^Picked for 64 GB of memory/) });
    expect(cfg.model).toBeUndefined();
  });

  it('is rules only until the local model is ready', async () => {
    const { url } = await ollama(['qwen3:latest']);
    const { m } = make(url, { provider: 'ollama' });
    expect(m.rulesOnly()).toBe(true); // not checked yet
    await m.check();
    expect(m.view()).toEqual({ state: 'no-model', models: ['qwen3:latest'], recommended: recommendedModel(16 * 2 ** 30) });
    expect(m.rulesOnly()).toBe(true);
    const ready = make(url, { provider: 'ollama', model: 'qwen3' }).m;
    await ready.check();
    expect(ready.rulesOnly()).toBe(false);
  });

  it('a pull shows progress, then becomes the model and the state is ready', async () => {
    const { url, finish } = await ollama([]);
    const t = make(url, { provider: 'ollama' });
    await t.m.check();
    const pull = t.m.pull('hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M');
    await until(() => t.m.view()?.pull?.done === 50);
    expect(t.m.view()?.pull).toEqual({ model: 'hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M', done: 50, total: 100 });
    await expect(t.m.pull('qwen3')).rejects.toThrow(/already downloading/);
    finish();
    await pull;
    expect(t.cfg().model).toBe('hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M');
    expect(t.m.view()).toEqual({ state: 'ready', models: ['hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M'], recommended: recommendedModel(16 * 2 ** 30) });
  });

  it('Cancel stops the pull, leaves the model unset, and allows another', async () => {
    const { url } = await ollama([]);
    const t = make(url, { provider: 'ollama' });
    await t.m.check();
    const pull = t.m.pull('qwen3');
    await until(() => t.m.view()?.pull?.done === 50);
    await t.m.cancel();
    await pull;
    expect(t.m.view()?.pull).toBeUndefined();
    expect(t.cfg().model).toBeUndefined();
  });

  it('refuses a name that is not a model name', async () => {
    const { m } = make('http://127.0.0.1:9', { provider: 'ollama' });
    await expect(m.pull('qwen3; rm -rf /')).rejects.toThrow(/model name/);
  });

  it('opens Ollama or its download page only when asked', async () => {
    const t = make('http://127.0.0.1:9', { provider: 'ollama' });
    expect(t.ran).toEqual([]);
    await t.m.open('app');
    await t.m.open('download');
    expect(t.ran).toEqual([['open', '-a', 'Ollama'], ['open', 'https://ollama.com/download']]);
    await expect(t.m.open('x' as 'app')).rejects.toThrow();
  });
});
