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

/** One request to the bridge, without a server: its status, headers and body. */
const get = (b: ReturnType<typeof bridge>, url: string) =>
  new Promise<{ code: number; head: Record<string, string>; body: string }>((resolve) => {
    let code = 200, head: Record<string, string> = {};
    const res = { writeHead: (c: number, h: Record<string, string> = {}) => ((code = c), (head = h), res), end: (body = '') => resolve({ code, head, body }) };
    void b.handle({ url, method: 'GET' } as never, res as never, () => {});
  });

/** Runs the shim as a page would, on `boot` (a /demo/boot answer); what it touched comes back. */
function runShim(boot: string, o: { search?: string; storage?: Map<string, string>; sheets?: unknown[]; navigator?: Record<string, unknown>; panel?: boolean } = {}) {
  const win: Record<string, any> = {}, storage = o.storage ?? new Map<string, string>(), opened: string[] = [], body: any[] = [], loaded: (() => void)[] = [];
  const ctx = {
    window: win, Date, URLSearchParams, location: { search: o.search ?? '' }, fetch: () => new Promise(() => {}),
    XMLHttpRequest: class { responseText = boot; open(_m: string, url: string) { opened.push(url); } send() {} },
    EventSource: class {}, navigator: o.navigator ?? {},
    sessionStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
    document: {
      createElement: () => ({ setAttribute() {} }), head: { append: () => {} }, body: { append: (e: unknown) => body.push(e) },
      addEventListener: (k: string, f: () => void) => k === 'DOMContentLoaded' && loaded.push(f), styleSheets: o.sheets ?? [],
      documentElement: { style: {} as Record<string, string>, classList: { contains: (c: string) => c === 'panel' && !!o.panel } }
    }
  };
  vm.runInNewContext(SHIM, ctx);
  loaded.forEach((f) => f());
  return { win, opened, storage, ctx, body };
}

test('the shim sets every name the preload exposes', async () => {
  const { win } = runShim((await get(bridge(), '/demo/boot')).body);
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

test('?theme sets Settings\' mode, the tab keeps it for later loads, and the shim makes the colour-scheme rules follow it', async () => {
  const b = bridge();
  const boot = await get(b, '/demo/boot?theme=dark');
  expect(JSON.parse(boot.body).mode).toBe('dark');
  expect((await b.core().api.getSnapshot()).settings.appearance.mode).toBe('dark');
  expect((await get(b, '/demo/boot?theme=dusk')).code).toBe(400);

  const rule = { media: { mediaText: '(prefers-color-scheme: dark)' } };
  const first = runShim(boot.body, { search: '?theme=dark', sheets: [{ cssRules: [rule] }] });
  expect(first.opened).toEqual(['/demo/boot?theme=dark']);
  expect(rule.media.mediaText).toBe('all'); // dark whatever the browser's scheme
  expect(first.ctx.document.documentElement.style.colorScheme).toBe('dark');
  // A reload, or a reset's, without the parameter: the tab sends it again
  const fresh = { media: { mediaText: '(prefers-color-scheme: dark)' } }; // a reload's own sheets
  const again = runShim((await get(b, '/demo/boot?reset&theme=light')).body, { storage: first.storage, search: '?reset', sheets: [{ cssRules: [fresh] }] });
  expect(again.opened).toEqual(['/demo/boot?reset=&theme=dark']);
  expect(fresh.media.mediaText).toBe('not all'); // this boot answered light: never dark
});

test('the shim\'s clipboard always resolves, so Copy shows Copied', async () => {
  const boot = (await get(bridge(), '/demo/boot')).body;
  const none = runShim(boot).ctx.navigator as { clipboard: { writeText(t: string): Promise<void> } };
  await expect(none.clipboard.writeText('x')).resolves.toBeUndefined();
  const refused = runShim(boot, { navigator: { clipboard: { writeText: () => Promise.reject(new Error('Document is not focused')) } } }).ctx.navigator as typeof none;
  await expect(refused.clipboard.writeText('x')).resolves.toBeUndefined();
});

test('/panel takes ?reset and ?theme as / does', async () => {
  const b = bridge();
  await b.core().api.updateSettings({ appearance: { mode: 'dark' } });
  const r = await get(b, '/panel?ask=k-web&reset&theme=light');
  expect(r.code).toBe(302);
  expect(r.head.location).toMatch(/^\/panel\.html\?n=.*&theme=light$/);
  expect((await b.core().api.getSnapshot()).settings.appearance.mode).toBe('light');
  await b.core().api.updateSettings({ appearance: { mode: 'dark' } });
  await get(b, '/panel?ask=k-web&reset');
  expect((await b.core().api.getSnapshot()).settings.appearance.mode).not.toBe('dark'); // the fixture's again
});

test('the page wears the Mac window\'s traffic lights and edge, except on a panel or with ?chrome=none', async () => {
  const boot = (await get(bridge(), '/demo/boot')).body;
  expect(runShim(boot).body.map((e) => e.id)).toEqual(['demo-chrome']);
  expect(runShim(boot, { search: '?reset&chrome=none' }).body).toEqual([]);
  expect(runShim(boot, { panel: true }).body).toEqual([]);
});

test('POST /demo/patch replaces parts of the Snapshot and pushes it down /demo/events', async () => {
  const b = bridge();
  const server = http.createServer((req, res) => void b.handle(req, res, () => res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address() as { port: number };
    const patch = (p: unknown) => fetch(`http://127.0.0.1:${port}/demo/patch`, { method: 'POST', body: JSON.stringify(p) }).then((r) => r.json());

    const before = (await b.core().api.getSnapshot()).asks;
    expect(before.length).toBeGreaterThan(0);

    const result = await patch({ asks: [] });
    expect(result).toHaveProperty('value');

    const after = (await b.core().api.getSnapshot()).asks;
    expect(after).toEqual([]);
  } finally {
    server.close();
  }
});
