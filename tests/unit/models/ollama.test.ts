// Ollama's state, pulls and cancel (spec 6.4.1, Task G1). MOCK: a stub HTTP server on a random port stands in for
// Ollama's REST API; its replies are shaped like Ollama 0.40's (/api/version, /api/tags, the /api/pull stream).
import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ollamaInstalled, ollamaSetup, OLLAMA_URL, pullModel, sameModel } from '../../../src/main/models/ollama';

type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
let server: http.Server | undefined;

async function stub(h: Handler): Promise<string> {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => h(req, body, res));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A port nothing listens on: Ollama isn't running. */
async function deadUrl(): Promise<string> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

const json = (res: http.ServerResponse, v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
const tags = (...names: string[]) => ({ models: names.map((name) => ({ name, model: name, size: 1 })) });

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
});

describe('ollamaSetup', () => {
  it('defaults to Ollama on 127.0.0.1:11434', () => {
    expect(OLLAMA_URL).toBe('http://127.0.0.1:11434');
  });

  it('is not-installed when nothing answers and there is no Ollama app or command', async () => {
    expect(await ollamaSetup(undefined, { baseUrl: await deadUrl(), installed: () => false })).toEqual({ state: 'not-installed', models: [] });
  });

  it('is not-running when installed but /api/version fails', async () => {
    expect(await ollamaSetup('qwen3', { baseUrl: await deadUrl(), installed: () => true })).toEqual({ state: 'not-running', models: [] });
  });

  it('is not-running when /api/version answers with an error', async () => {
    const url = await stub((_q, _b, res) => res.writeHead(500).end());
    expect((await ollamaSetup('qwen3', { baseUrl: url, installed: () => true })).state).toBe('not-running');
  });

  it('is no-model when running without the chosen model, and lists what it has', async () => {
    const url = await stub((req, _b, res) => (req.url === '/api/version' ? json(res, { version: '0.40.17' }) : json(res, tags('qwen3-coder:latest'))));
    expect(await ollamaSetup('qwen3', { baseUrl: url, installed: () => false })).toEqual({ state: 'no-model', models: ['qwen3-coder:latest'] });
    expect((await ollamaSetup(undefined, { baseUrl: url })).state).toBe('no-model'); // no model chosen yet
  });

  it('is ready when the chosen model is in /api/tags, with or without :latest', async () => {
    const url = await stub((req, _b, res) => (req.url === '/api/version' ? json(res, { version: '0.40.17' }) : json(res, tags('qwen3:latest', 'hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M'))));
    expect(await ollamaSetup('qwen3', { baseUrl: url })).toEqual({ state: 'ready', models: ['qwen3:latest', 'hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M'] });
    expect((await ollamaSetup('hf.co/qwen/qwen3-4b-gguf:q4_k_m', { baseUrl: url })).state).toBe('ready');
  });
});

describe('sameModel', () => {
  it('treats a bare name as :latest and ignores case', () => {
    expect(sameModel('qwen3', 'qwen3:latest')).toBe(true);
    expect(sameModel('qwen3:8b', 'qwen3:latest')).toBe(false);
    expect(sameModel('HF.co/A/B:Q4_K_M', 'hf.co/a/b:q4_k_m')).toBe(true);
  });
});

describe('ollamaInstalled', () => {
  it('finds the app in /Applications, or ollama on the PATH', () => {
    expect(ollamaInstalled('/usr/bin:/bin', (p) => p === '/Applications/Ollama.app')).toBe(true);
    expect(ollamaInstalled('/usr/bin:/somewhere/bin', (p) => p === '/somewhere/bin/ollama')).toBe(true);
    expect(ollamaInstalled('/usr/bin:/bin', () => false)).toBe(false);
  });
});

describe('pullModel', () => {
  it('posts the model with stream on, and reports bytes done of total across layers', async () => {
    let got: unknown;
    const url = await stub((req, body, res) => {
      got = { url: req.url, method: req.method, body: JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"status":"pulling manifest"}\n');
      res.write('{"status":"pulling a3de","digest":"sha256:a3de","total":1000,"completed":250}\n');
      res.write('{"status":"pulling a3de","digest":"sha256:a3de","total":1000,"completed":1000}\n{"status":"pulling ae37","digest":"sha256:ae37","total":200');
      res.write(',"completed":100}\n{"status":"verifying sha256 digest"}\n{"status":"success"}\n');
      res.end();
    });
    const seen: [number, number][] = [];
    await pullModel('hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M', (p) => seen.push([p.done, p.total]), { baseUrl: url });
    expect(got).toEqual({ url: '/api/pull', method: 'POST', body: { model: 'hf.co/Qwen/Qwen3-4B-GGUF:Q4_K_M', stream: true } });
    expect(seen).toContainEqual([250, 1000]);
    expect(seen).toContainEqual([1100, 1200]);
  });

  it('fails with the error Ollama streams', async () => {
    const url = await stub((_q, _b, res) => res.writeHead(200).end('{"status":"pulling manifest"}\n{"error":"pull model manifest: file does not exist"}\n'));
    await expect(pullModel('hf.co/x/y:Q4_K_M', () => {}, { baseUrl: url })).rejects.toThrow('file does not exist');
  });

  it('fails when the stream ends without success', async () => {
    const url = await stub((_q, _b, res) => res.writeHead(200).end('{"status":"pulling manifest"}\n'));
    await expect(pullModel('qwen3', () => {}, { baseUrl: url })).rejects.toThrow(/before it finished/);
  });

  it('stops when cancelled: the request is aborted and the connection closed', async () => {
    let closed!: () => void;
    const gone = new Promise<void>((r) => (closed = r));
    const url = await stub((_q, _b, res) => {
      res.on('close', () => closed());
      res.writeHead(200).write('{"status":"pulling a3de","digest":"sha256:a3de","total":1000,"completed":10}\n'); // and never finishes
    });
    const ac = new AbortController();
    const pull = pullModel('qwen3', () => ac.abort(), { baseUrl: url, signal: ac.signal });
    await expect(pull).rejects.toThrow(/abort/i);
    await gone;
  });
});
