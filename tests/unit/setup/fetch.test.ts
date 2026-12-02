// Downloads (setup spec 3.6): the redirect allowlist on every hop, the SHA-256 and size checks, progress, and the
// scratch folder. MOCK: a stub fetch answers by URL, so nothing goes on the network; the real HTTP path, abort
// included, is in tests/integration/setup-install.int.test.ts.
import { afterAll, describe, expect, test } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALLOW, allowed, download, follow, scratch, SHA_MISMATCH, STALLED } from '../../../src/main/setup/fetch';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-fetch-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

type Route = Response | (() => Response);
function stub(routes: Record<string, Route>, calls: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const r = routes[url];
    if (!r) throw new Error(`stub: nothing at ${url}`);
    return typeof r === 'function' ? r() : r;
  }) as typeof fetch;
}
const to = (location: string, status = 302) => new Response(null, { status, headers: { location } });

describe('allowed', () => {
  test('https on the list only', () => {
    expect(ALLOW).toEqual(['https://github.com', 'https://objects.githubusercontent.com', 'https://release-assets.githubusercontent.com', 'https://herdr.dev', 'https://releases.herdr.dev', 'https://ollama.com', 'https://awscli.amazonaws.com']);
    expect(allowed('https://github.com/cli/cli/releases/download/v1/gh.zip')).toBe(true);
    expect(allowed('https://release-assets.githubusercontent.com/x?sig=1')).toBe(true);
    expect(allowed('http://github.com/x')).toBe(false);
    expect(allowed('https://github.com.evil.example/x')).toBe(false);
    expect(allowed('https://github.com:8443/x')).toBe(false);
    expect(allowed('https://example.com/x')).toBe(false);
    expect(allowed('not a url')).toBe(false);
  });

  test('http://127.0.0.1 only when the caller adds it', () => {
    expect(allowed('http://127.0.0.1:5000/x')).toBe(false);
    expect(allowed('http://127.0.0.1:5000/x', ['http://127.0.0.1:5000'])).toBe(true);
  });
});

describe('follow', () => {
  test('follows redirects by hand, checking each hop, with Switchboard\'s User-Agent', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const f = stub({
      'https://github.com/a': to('https://release-assets.githubusercontent.com/b'),
      'https://release-assets.githubusercontent.com/b': to('/c', 301),
      'https://release-assets.githubusercontent.com/c': new Response('body')
    }, calls);
    const res = await follow('https://github.com/a', { fetch: f });
    expect(await res.text()).toBe('body');
    expect(calls.map((c) => c.url)).toEqual(['https://github.com/a', 'https://release-assets.githubusercontent.com/b', 'https://release-assets.githubusercontent.com/c']);
    for (const c of calls) {
      expect(c.init?.redirect).toBe('manual');
      expect((c.init?.headers as Record<string, string>)['user-agent']).toBe('Switchboard');
    }
  });

  test('a hop off the list is refused before it is fetched, http or another host', async () => {
    for (const off of ['https://evil.example/x', 'http://objects.githubusercontent.com/x']) {
      const calls: { url: string }[] = [];
      const f = stub({ 'https://github.com/a': to(off) }, calls);
      await expect(follow('https://github.com/a', { fetch: f })).rejects.toThrow(`Won't download from ${new URL(off).origin}`);
      expect(calls.map((c) => c.url)).toEqual(['https://github.com/a']);
    }
    await expect(follow('https://evil.example/x', { fetch: stub({}) })).rejects.toThrow("Won't download from https://evil.example");
  });

  test('at most 5 redirects', async () => {
    const routes: Record<string, Route> = {};
    for (let i = 0; i < 6; i++) routes[`https://github.com/${i}`] = to(`https://github.com/${i + 1}`);
    routes['https://github.com/6'] = new Response('end');
    await expect(follow('https://github.com/1', { fetch: stub(routes) })).resolves.toBeDefined(); // 1 -> 6: five hops
    await expect(follow('https://github.com/0', { fetch: stub(routes) })).rejects.toThrow('Too many redirects');
  });
});

describe('download', () => {
  const body = Buffer.from('x'.repeat(10_000));
  const ok = () => new Response(body, { headers: { 'content-length': String(body.length) } });

  test('streams to dest when the SHA-256 matches, with progress', async () => {
    const dest = path.join(tmp, 'ok');
    const seen: [number, number][] = [];
    await download('https://github.com/f', dest, { sha256: sha(body), size: body.length, fetch: stub({ 'https://github.com/f': ok }), onProgress: (d, t) => seen.push([d, t]) });
    expect(fs.readFileSync(dest)).toEqual(body);
    expect(seen.at(-1)).toEqual([body.length, body.length]);
  });

  test('a different SHA-256: rejected, and nothing is left', async () => {
    const dest = path.join(tmp, 'bad-sha');
    await expect(download('https://github.com/f', dest, { sha256: sha('other'), fetch: stub({ 'https://github.com/f': ok }) })).rejects.toThrow(SHA_MISMATCH);
    expect(SHA_MISMATCH).toBe("The download's SHA-256 doesn't match. Nothing was installed.");
    expect(fs.existsSync(dest)).toBe(false);
  });

  test('more bytes than the size: rejected, by its Content-Length or as it streams', async () => {
    const dest = path.join(tmp, 'big');
    const big = () => new Response(body); // no Content-Length
    await expect(download('https://github.com/f', dest, { sha256: sha(body), size: 9_999, fetch: stub({ 'https://github.com/f': ok }) })).rejects.toThrow('bigger');
    await expect(download('https://github.com/f', dest, { sha256: sha(body), size: 9_999, fetch: stub({ 'https://github.com/f': big }) })).rejects.toThrow('bigger');
    expect(fs.existsSync(dest)).toBe(false);
  });

  test('an error status is a failure', async () => {
    await expect(download('https://github.com/f', path.join(tmp, '404'), { sha256: sha(body), fetch: stub({ 'https://github.com/f': () => new Response('no', { status: 404 }) }) })).rejects.toThrow('404');
  });

  test('a download that stops sending: rejected once idle too long, and nothing is left', async () => {
    const dest = path.join(tmp, 'stall');
    const stalled = (async (_u: string, init?: RequestInit) => {
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('abc'));
          init?.signal?.addEventListener('abort', () => c.error(init.signal!.reason));
        }
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    await expect(download('https://github.com/x', dest, { sha256: sha('abcdef'), fetch: stalled, idleMs: 50 })).rejects.toThrow(STALLED);
    expect(fs.existsSync(dest)).toBe(false);
  });

  test('never writes over a file that is there', async () => {
    const dest = path.join(tmp, 'there');
    fs.writeFileSync(dest, 'mine');
    await expect(download('https://github.com/f', dest, { sha256: sha(body), fetch: stub({ 'https://github.com/f': ok }) })).rejects.toThrow();
    expect(fs.readFileSync(dest, 'utf8')).toBe('mine');
  });
});

test('scratch: a new empty folder under <cache>/setup each time', () => {
  const a = scratch(path.join(tmp, 'cache')), b = scratch(path.join(tmp, 'cache'));
  expect(a).not.toBe(b);
  for (const d of [a, b]) {
    expect(path.dirname(d)).toBe(path.join(tmp, 'cache/setup'));
    expect(fs.readdirSync(d)).toEqual([]);
    expect(fs.statSync(d).mode & 0o777).toBe(0o700);
  }
});
