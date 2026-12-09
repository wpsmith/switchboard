// The browser demo's bridge (scripts/demo-web.ts) can't drift from the preload: every name the preload puts on
// window.inbox is on the shim's, and every CoreApi channel reaches FakeCore over /demo/invoke.
import { expect, test } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import { CHANNELS, CLAUDE_CHANNELS, REVIEW_CHANNELS } from '../../src/shared/ipc';
import { bridge, METHODS, SHIM } from '../../scripts/demo-web';

/** The names src/preload/index.ts exposes: its channel maps, and each `api.<name> =` it sets by hand. */
const preloadNames = (): string[] => {
  const src = fs.readFileSync(new URL('../../src/preload/index.ts', import.meta.url), 'utf8');
  return [...Object.keys({ ...CHANNELS, ...REVIEW_CHANNELS, ...CLAUDE_CHANNELS }), ...[...src.matchAll(/^api\.(\w+) =/gm)].map((m) => m[1]!)];
};

test('the shim sets every name the preload exposes', async () => {
  const b = bridge();
  const boot = await new Promise<string>((resolve) => {
    const res = { writeHead: () => res, end: (s: string) => resolve(s) };
    void b.handle({ url: '/demo/boot', method: 'GET' } as never, res as never, () => {});
  });
  const win: Record<string, any> = {};
  vm.runInNewContext(SHIM, {
    window: win, Date, URLSearchParams, location: { search: '' }, fetch: () => new Promise(() => {}),
    XMLHttpRequest: class { responseText = boot; open() {} send() {} },
    EventSource: class {},
    document: { createElement: () => ({}), head: { append: () => {} } }
  });
  const missing = preloadNames().filter((n) => typeof win.inbox[n] !== 'function');
  expect(missing).toEqual([]);
  expect(typeof win.panel.act).toBe('function');
});

test('every CoreApi channel has a route to FakeCore', async () => {
  const b = bridge();
  expect(METHODS.filter((m) => typeof b.core().api[m] !== 'function')).toEqual([]);
  expect(new Set([...METHODS, 'onSnapshot', 'onSearchEvent'])).toEqual(new Set(Object.keys(CHANNELS)));
  const server = http.createServer((req, res) => void b.handle(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address() as { port: number };
    const call = (m: string, args: unknown[]) => fetch(`http://127.0.0.1:${port}/demo/invoke/${m}`, { method: 'POST', body: JSON.stringify(args) }).then((r) => r.json());
    expect((await call('getSnapshot', [])).value.sessions.length).toBeGreaterThan(0);
    expect((await call('summarize', ['acme-api'])).value.text).toContain('invoices');
    expect(await call('noSuchMethod', [])).toEqual({ error: 'No method "noSuchMethod"' });
  } finally {
    server.close();
  }
});
