// The schema cache (spec 5.4, plan Task 4): a fake fetch, temp folders and a fixed clock. Nothing goes online.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCHEMA_REFRESH_MS, SchemaCache } from '../../../src/main/claude-settings/schema-cache';

const URL = 'https://schemas.test/claude-code-settings.json';
const CATALOG = 'https://schemas.test/catalog.json';
// The rule pattern of the 2026-11-21 schema (spec 3).
const PATTERN = '^((Agent|Artifact|Bash|Cd|Edit|EnterWorktree|ExitPlanMode|Glob|Grep|KillShell|LSP|Monitor|MultiEdit|NotebookEdit|PowerShell|Read|ShareOnboardingGuide|Skill|TaskCreate|TaskGet|TaskList|TaskOutput|TaskStop|TaskUpdate|TodoWrite|ToolSearch|WebFetch|WebSearch|Workflow|Write)(\\([^)]+\\))?|mcp__.*)$';
const BUNDLED = { $id: 'bundled', properties: { permissions: {} }, $defs: { permissionRule: { type: 'string', pattern: PATTERN } } };
const FRESH = { $id: 'fresh', properties: { permissions: {}, attribution: {} } };

let tmp: string, dir: string, bundledDir: string, now: number;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-schema-'));
  dir = path.join(tmp, 'schemas');
  bundledDir = path.join(tmp, 'bundled');
  fs.mkdirSync(bundledDir);
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.json'), JSON.stringify(BUNDLED));
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.meta.json'), JSON.stringify({ fetchedAt: 1_000 }));
  now = 10_000_000;
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

type Route = (init?: RequestInit) => Response;
/** A fetch that answers from `routes` by URL (404 otherwise) and records every call. */
function fakeFetch(routes: Record<string, Route>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => (routes[String(url)] ?? (() => new Response('', { status: 404 })))(init));
}
const json = (body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status: 200, headers });
const make = (fetch: ReturnType<typeof fakeFetch>, url = URL) =>
  new SchemaCache({ dir, bundledDir, url, catalogUrl: CATALOG, fetch: fetch as unknown as typeof globalThis.fetch, now: () => now });
/** The calls to the settings schema's own URL (each refresh also asks the catalog). */
const schemaCalls = (fetch: ReturnType<typeof fakeFetch>) => fetch.mock.calls.filter(([u]) => String(u) === URL);
const header = (init: RequestInit | undefined, name: string) => (init?.headers as Record<string, string> | undefined)?.[name];

test('with no cache, current() is the bundled copy', () => {
  expect(make(fakeFetch({})).current()).toEqual({ schema: BUNDLED, fetchedAt: 1_000, source: 'bundled' });
});

test('offline: a fetch that rejects keeps the bundled copy, and neither refresh throws', async () => {
  const fetch = vi.fn(async () => { throw new TypeError('fetch failed'); });
  const c = make(fetch as never);
  await expect(c.refresh()).resolves.toEqual({ ok: false, fetchedAt: 1_000 });
  await expect(c.refreshIfStale()).resolves.toBeUndefined();
  expect(c.current().source).toBe('bundled');
  expect(fs.existsSync(path.join(dir, 'claude-code-settings.json'))).toBe(false);
});

test('a 200 is cached with its ETag and becomes current; it follows redirects with a 10 s timeout', async () => {
  const fetch = fakeFetch({ [URL]: json(FRESH, { etag: '"v1"' }) });
  const c = make(fetch);
  await expect(c.refresh()).resolves.toEqual({ ok: true, fetchedAt: now });
  expect(c.current()).toEqual({ schema: FRESH, fetchedAt: now, source: 'cached' });
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'claude-code-settings.meta.json'), 'utf8'))).toEqual({ etag: '"v1"', fetchedAt: now });
  const init = fetch.mock.calls[0][1]!;
  expect(init.redirect).toBe('follow');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(header(init, 'if-none-match')).toBeUndefined();
  // A fresh instance reads the same copy from disk, and leaves no temp files behind.
  expect(make(fakeFetch({})).current().source).toBe('cached');
  expect(fs.readdirSync(dir).filter((f) => f.startsWith('claude-code-settings')).sort()).toEqual(['claude-code-settings.json', 'claude-code-settings.meta.json']);
});

test('a cached copy older than the bundled one (after an app update) gives way to the bundled one', async () => {
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'claude-code-settings.json'), JSON.stringify(FRESH));
  fs.writeFileSync(path.join(dir, 'claude-code-settings.meta.json'), JSON.stringify({ fetchedAt: 500 }));
  expect(make(fakeFetch({})).current().source).toBe('bundled');
});

test('a 200 whose body is not JSON, or has no object properties, is ignored and keeps what is there', async () => {
  const bodies = ['<html>oops</html>', JSON.stringify({ title: 'no properties' }), JSON.stringify({ properties: [] }), 'null'];
  for (const body of bodies) {
    const c = make(fakeFetch({ [URL]: () => new Response(body, { status: 200 }) }));
    expect((await c.refresh()).ok).toBe(false);
    expect(c.current().source).toBe('bundled');
  }
  const c = make(fakeFetch({ [URL]: () => new Response('', { status: 500 }) }));
  expect((await c.refresh()).ok).toBe(false);
  expect(fs.existsSync(path.join(dir, 'claude-code-settings.json'))).toBe(false);
});

test('a 304 sends if-none-match with the stored ETag and only moves fetchedAt', async () => {
  let call = 0;
  const fetch = fakeFetch({ [URL]: () => (++call === 1 ? new Response(JSON.stringify(FRESH), { status: 200, headers: { etag: '"v1"' } }) : new Response(null, { status: 304 })) });
  const c = make(fetch);
  await c.refresh();
  const first = now;
  now += 5_000;
  await expect(c.refresh()).resolves.toEqual({ ok: true, fetchedAt: now });
  expect(header(schemaCalls(fetch)[1][1], 'if-none-match')).toBe('"v1"');
  expect(c.current()).toEqual({ schema: FRESH, fetchedAt: now, source: 'cached' });
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'claude-code-settings.meta.json'), 'utf8'))).toEqual({ etag: '"v1"', fetchedAt: first + 5_000 });
});

test('refreshIfStale() fetches with no cache, not again within 24 h, and again after', async () => {
  const fetch = fakeFetch({ [URL]: json(FRESH) });
  const c = make(fetch);
  await c.refreshIfStale();
  expect(schemaCalls(fetch)).toHaveLength(1);
  now += SCHEMA_REFRESH_MS - 1;
  await c.refreshIfStale();
  expect(schemaCalls(fetch)).toHaveLength(1);
  now += 1;
  await c.refreshIfStale();
  expect(schemaCalls(fetch)).toHaveLength(2);
});

test("url: '' never calls fetch", async () => {
  const fetch = fakeFetch({ [URL]: json(FRESH) });
  const c = make(fetch, '');
  await c.refreshIfStale();
  expect((await c.refresh()).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

test("rulePattern() is the schema's permissionRule pattern", () => {
  const re = make(fakeFetch({})).rulePattern()!;
  for (const ok of ['Bash(npm run build)', 'mcp__github__search_repositories', 'Read(//Users/me/secrets/**)', 'Bash(git add:*)', 'Edit']) expect(re.test(ok), ok).toBe(true);
  for (const bad of ['Bash(echo $(date))', 'Frobnicate']) expect(re.test(bad), bad).toBe(false);
});

test('rulePattern() falls back to the bundled copy when the current one has none, and is null with neither', async () => {
  const c = make(fakeFetch({ [URL]: json(FRESH) }));
  await c.refresh();
  expect(c.current().source).toBe('cached');
  expect(c.rulePattern()!.test('Bash(ls)')).toBe(true);
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.json'), '{');
  expect(make(fakeFetch({})).rulePattern()).toBeNull();
});

test('a corrupt cache file falls back to the bundled copy, and the next fetch replaces it without an ETag', async () => {
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'claude-code-settings.json'), '{"properties": {');
  fs.writeFileSync(path.join(dir, 'claude-code-settings.meta.json'), JSON.stringify({ etag: '"old"', fetchedAt: now }));
  const fetch = fakeFetch({ [URL]: json(FRESH, { etag: '"v2"' }) });
  const c = make(fetch);
  expect(c.current().source).toBe('bundled');
  await c.refreshIfStale();
  expect(header(fetch.mock.calls[0][1], 'if-none-match')).toBeUndefined();
  expect(c.current()).toEqual({ schema: FRESH, fetchedAt: now, source: 'cached' });
});

test('a broken bundled copy and no cache still never throws', () => {
  fs.writeFileSync(path.join(bundledDir, 'claude-code-settings.json'), 'nope');
  expect(make(fakeFetch({})).current()).toEqual({ schema: {}, fetchedAt: 0, source: 'bundled' });
});

test("the catalog: an entry whose fileMatch covers .mcp.json is cached as project-mcp; claude-code-settings never comes from it", async () => {
  const MCP = { $id: 'mcp', properties: { mcpServers: {} } };
  const fetch = fakeFetch({
    [URL]: json(FRESH),
    [CATALOG]: json({ schemas: [
      { name: 'Claude Code settings', fileMatch: ['**/.claude/settings.json'], url: 'https://schemas.test/other-settings.json' },
      { name: 'MCP', fileMatch: ['**/.mcp.json'], url: 'https://schemas.test/mcp.json' }
    ] }),
    'https://schemas.test/mcp.json': json(MCP),
    'https://schemas.test/other-settings.json': json({ properties: { wrong: {} } })
  });
  const c = make(fetch);
  expect(c.other('project-mcp')).toBeNull();
  await c.refresh();
  expect(c.other('project-mcp')).toEqual(MCP);
  expect(c.other('desktop-config')).toBeNull();
  expect(c.other('desktop-mcp')).toBeNull();
  expect(c.current().schema).toEqual(FRESH);
  expect(fetch.mock.calls.map(([u]) => String(u))).not.toContain('https://schemas.test/other-settings.json');
});

test('the catalog: a bare-name fileMatch covers any folder, and a catalog with only settings.json leaves all three null', async () => {
  const DESKTOP = { properties: { mcpServers: {} } };
  const withBare = make(fakeFetch({
    [URL]: json(FRESH),
    [CATALOG]: json({ schemas: [{ name: 'Desktop', fileMatch: ['claude_desktop_config.json'], url: 'https://schemas.test/desktop.json' }] }),
    'https://schemas.test/desktop.json': json(DESKTOP)
  }));
  await withBare.refresh();
  expect(withBare.other('desktop-mcp')).toEqual(DESKTOP);

  fs.rmSync(dir, { recursive: true, force: true });
  const only = make(fakeFetch({
    [URL]: json(FRESH),
    [CATALOG]: json({ schemas: [{ name: 'Claude Code settings', fileMatch: ['**/.claude/settings.json'], url: 'https://schemas.test/s.json' }] })
  }));
  expect((await only.refresh()).ok).toBe(true);
  for (const k of ['desktop-config', 'project-mcp', 'desktop-mcp'] as const) expect(only.other(k)).toBeNull();
});

test('a catalog that fails or is junk does not fail the refresh', async () => {
  for (const cat of [() => new Response('', { status: 503 }), () => new Response('not json', { status: 200 }), json({ schemas: 'x' })]) {
    const c = make(fakeFetch({ [URL]: json(FRESH), [CATALOG]: cat }));
    expect((await c.refresh()).ok).toBe(true);
    expect(c.other('project-mcp')).toBeNull();
  }
});

test('the bundled copy in resources/schemas is a real Claude Code settings schema', () => {
  const at = path.resolve(__dirname, '../../../resources/schemas');
  const schema = JSON.parse(fs.readFileSync(path.join(at, 'claude-code-settings.json'), 'utf8'));
  expect(schema.properties.attribution).toBeTypeOf('object');
  expect(schema.properties.permissions).toBeTypeOf('object');
  expect(schema.$defs.permissionRule.pattern).toBeTypeOf('string');
  expect(JSON.parse(fs.readFileSync(path.join(at, 'claude-code-settings.meta.json'), 'utf8')).fetchedAt).toBeTypeOf('number');
  const c = new SchemaCache({ dir: path.join(tmp, 'none'), bundledDir: at, url: '', catalogUrl: '' });
  expect(c.current().source).toBe('bundled');
  expect(c.rulePattern()!.test('Bash(npm run build)')).toBe(true);
});
