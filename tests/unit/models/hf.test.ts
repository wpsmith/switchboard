// Hugging Face GGUF search and quantizations (spec 6.4.1, Task G1). MOCK: a stub HTTP server on a random port
// serves JSON recorded once, live, from huggingface.co/api (tests/fixtures/hf), in place of Hugging Face.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { defaultQuant, ggufQuants, HF_URL, quantsFromFiles, searchGguf } from '../../../src/main/models/hf';

const FIX = path.resolve(import.meta.dirname, '../../fixtures/hf');
const fixture = (name: string) => fs.readFileSync(path.join(FIX, name), 'utf8');
let server: http.Server | undefined;
let asked: string[] = [];

async function stub(routes: Record<string, string>): Promise<string> {
  asked = [];
  server = http.createServer((req, res) => {
    asked.push(req.url!);
    const body = routes[new URL(req.url!, 'http://x').pathname];
    if (body === undefined) return void res.writeHead(404).end('{"error":"Repository not found"}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(body);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
});

describe('searchGguf', () => {
  it('asks the public model search for GGUF models by downloads, 20 at most, and keeps id and downloads', async () => {
    expect(HF_URL).toBe('https://huggingface.co');
    const url = await stub({ '/api/models': fixture('search-qwen3.json') });
    const found = await searchGguf('qwen3', url);
    expect(asked).toEqual(['/api/models?search=qwen3&filter=gguf&sort=downloads&limit=20']);
    expect(found).toHaveLength(20);
    expect(found[0]).toEqual({ id: 'unsloth/Qwen3.8-27B-GGUF', downloads: 7532043 });
    expect(found.every((m) => /^[\w.-]+\/[\w.-]+$/.test(m.id) && Number.isFinite(m.downloads))).toBe(true);
  });

  it('encodes the query', async () => {
    const url = await stub({ '/api/models': '[]' });
    expect(await searchGguf('qwen 3&x', url)).toEqual([]);
    expect(asked[0]).toBe('/api/models?search=qwen+3%26x&filter=gguf&sort=downloads&limit=20');
  });

  it('throws on an error answer', async () => {
    const url = await stub({});
    await expect(searchGguf('qwen3', url)).rejects.toThrow(/404/);
  });
});

describe('ggufQuants', () => {
  it('reads the quantizations from the .gguf file names', async () => {
    const url = await stub({ '/api/models/Qwen/Qwen3-4B-GGUF': fixture('model-Qwen-Qwen3-4B-GGUF.json') });
    expect(await ggufQuants('Qwen/Qwen3-4B-GGUF', url)).toEqual(['Q4_K_M', 'Q5_0', 'Q5_K_M', 'Q6_K', 'Q8_0']);
  });

  it('handles split files, sub-folders and unsloth UD names, leaving out mmproj, imatrix and MTP files', async () => {
    const url = await stub({ '/api/models/unsloth/Qwen3.8-27B-GGUF': fixture('model-unsloth-Qwen3.8-27B-GGUF.json') });
    const q = await ggufQuants('unsloth/Qwen3.8-27B-GGUF', url);
    expect(q).toContain('BF16');
    expect(q).toContain('Q4_0');
    expect(q).toContain('UD-Q4_K_M');
    expect(q).toContain('UD-IQ1_M');
    expect(q.filter((x) => x === 'BF16')).toHaveLength(1); // two split files, one quantization
    expect(q).not.toContain('F16'); // only in mmproj-F16.gguf
    expect(q).toHaveLength(26);
  });

  it('refuses an id that is not owner/repo', async () => {
    await expect(ggufQuants('../../etc', 'http://127.0.0.1:9')).rejects.toThrow(/model id/);
  });
});

describe('quantsFromFiles and defaultQuant', () => {
  it('parses lower-case names too', () => {
    expect(quantsFromFiles(['qwen2.5-0.5b-instruct-q4_k_m.gguf', 'README.md', 'x-fp16.bin'])).toEqual(['Q4_K_M']);
  });

  it('preselects Q4_K_M when present, then a Q4_K_M variant, then the first', () => {
    expect(defaultQuant(['Q8_0', 'Q4_K_M'])).toBe('Q4_K_M');
    expect(defaultQuant(['UD-Q8_K_XL', 'UD-Q4_K_M'])).toBe('UD-Q4_K_M');
    expect(defaultQuant(['Q8_0', 'Q6_K'])).toBe('Q8_0');
    expect(defaultQuant([])).toBeUndefined();
  });
});
