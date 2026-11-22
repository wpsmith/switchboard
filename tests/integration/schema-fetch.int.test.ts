// The schema fetch over real HTTP (spec 5.4, plan Task 4), against a local node:http server on a random port:
// /old answers 301 to /new (as json.schemastore.org does to www.schemastore.org), and /new answers 200 with an ETag,
// or 304 when if-none-match carries it. No container: this needs only an HTTP server, which node:http is.
import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SchemaCache } from '../../src/main/claude-settings/schema-cache';

const SCHEMA = { $id: 'served', properties: { permissions: {}, attribution: {} } };
const ETAG = '"abc123"';

let tmp: string, server: http.Server, base: string, seen: { url: string; inm?: string }[];

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-schema-int-'));
  const bundledDir = path.join(tmp, 'bundled');
  fs.mkdirSync(bundledDir);
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.json'), JSON.stringify({ $id: 'bundled', properties: {} }));
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.meta.json'), JSON.stringify({ fetchedAt: 1 }));
  seen = [];
  server = http.createServer((req, res) => {
    seen.push({ url: req.url!, inm: req.headers['if-none-match'] });
    if (req.url === '/old') res.writeHead(301, { location: '/new' }).end();
    else if (req.url === '/new' && req.headers['if-none-match'] === ETAG) res.writeHead(304, { etag: ETAG }).end();
    else if (req.url === '/new') res.writeHead(200, { 'content-type': 'application/json', etag: ETAG }).end(JSON.stringify(SCHEMA));
    else if (req.url === '/catalog.json') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ schemas: [] }));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  if (server.listening) await new Promise((r) => server.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const make = (now: () => number) =>
  new SchemaCache({ dir: path.join(tmp, 'schemas'), bundledDir: path.join(tmp, 'bundled'), url: `${base}/old`, catalogUrl: `${base}/catalog.json`, now });

test('follows the 301, stores the schema and its ETag, then revalidates with if-none-match and gets a 304', async () => {
  let now = 1_000;
  const c = make(() => now);
  await expect(c.refresh()).resolves.toEqual({ ok: true, fetchedAt: 1_000 });
  expect(seen.slice(0, 2)).toEqual([{ url: '/old' }, { url: '/new' }]);
  expect(c.current()).toEqual({ schema: SCHEMA, fetchedAt: 1_000, source: 'cached' });

  now = 2_000;
  seen = [];
  await expect(c.refresh()).resolves.toEqual({ ok: true, fetchedAt: 2_000 });
  expect(seen.find((s) => s.url === '/new')).toEqual({ url: '/new', inm: ETAG });
  expect(c.current()).toEqual({ schema: SCHEMA, fetchedAt: 2_000, source: 'cached' });
});

test('with the server gone, refresh() is { ok: false } and current() is unchanged', async () => {
  const c = make(() => 1_000);
  await c.refresh();
  const before = c.current();
  await new Promise((r) => server.close(r));
  await expect(c.refresh()).resolves.toEqual({ ok: false, fetchedAt: 1_000 });
  expect(c.current()).toEqual(before);
  // A new instance (the next launch) reads the same cached copy.
  expect(make(() => 1_000).current()).toEqual(before);
});
