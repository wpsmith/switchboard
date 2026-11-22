// The Claude Code settings schema (spec 5.4): a copy cached in <data>/schemas with its ETag, refreshed at most daily,
// and the copy bundled in resources/schemas (scripts/refresh-schema.mjs). The newer of the two is current.
// At each successful refresh the schemastore catalog is checked for schemas for the other files (none exist today).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type SchemaKind = 'claude-code-settings' | 'desktop-config' | 'project-mcp' | 'desktop-mcp';
type OtherKind = Exclude<SchemaKind, 'claude-code-settings'>;

export const SCHEMA_REFRESH_MS = 86_400_000;
const TIMEOUT_MS = 10_000;
const NAME = 'claude-code-settings';
/** A path each kind's file could have, tested against a catalog entry's fileMatch. */
const SAMPLES: Record<OtherKind, string> = {
  'desktop-config': '/x/Claude-3p/configLibrary/0f8e.json',
  'project-mcp': '/x/.mcp.json',
  'desktop-mcp': '/x/claude_desktop_config.json'
};

interface Copy { schema: object; fetchedAt: number; etag?: string }
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSchema = (v: unknown): v is Json => isObject(v) && isObject(v.properties);
const readJson = (file: string): unknown => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } };

function readCopy(dir: string): Copy | null {
  const schema = readJson(path.join(dir, `${NAME}.json`));
  const meta = readJson(path.join(dir, `${NAME}.meta.json`));
  if (!isSchema(schema) || !isObject(meta) || typeof meta.fetchedAt !== 'number') return null;
  return { schema, fetchedAt: meta.fetchedAt, ...(typeof meta.etag === 'string' ? { etag: meta.etag } : {}) };
}

function compile(schema: object | undefined): RegExp | null {
  const defs = isObject(schema) ? schema.$defs : undefined;
  const rule = isObject(defs) ? defs.permissionRule : undefined;
  const p = isObject(rule) ? rule.pattern : undefined;
  if (typeof p !== 'string') return null;
  try { return new RegExp(p, 'u'); } catch { return null; }
}

/** Writes beside the target and renames into place, so a reader never sees half a file. */
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** A catalog fileMatch with no folder matches the name in any folder, as editors read it. */
const covers = (sample: string, glob: string) => path.matchesGlob(sample, glob.includes('/') ? glob : `**/${glob}`);

export class SchemaCache {
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private cached: Copy | null | undefined;
  private bundled: Copy | null | undefined;

  constructor(private readonly o: { dir: string; bundledDir: string; url: string; catalogUrl: string; fetch?: typeof fetch; now?: () => number }) {
    this.fetch = o.fetch ?? globalThis.fetch;
    this.now = o.now ?? Date.now;
  }

  private cache(): Copy | null { return this.cached === undefined ? (this.cached = readCopy(this.o.dir)) : this.cached; }
  private bundle(): Copy | null { return this.bundled === undefined ? (this.bundled = readCopy(this.o.bundledDir)) : this.bundled; }

  /** The newer of the cached and bundled copies. Never throws; a broken cache falls back to the bundled copy. */
  current(): { schema: object; fetchedAt: number; source: 'cached' | 'bundled' } {
    const c = this.cache(), b = this.bundle();
    if (c && (!b || c.fetchedAt > b.fetchedAt)) return { schema: c.schema, fetchedAt: c.fetchedAt, source: 'cached' };
    return { schema: b?.schema ?? {}, fetchedAt: b?.fetchedAt ?? 0, source: 'bundled' };
  }

  /** Fetches when the cache is older than SCHEMA_REFRESH_MS. Never throws. */
  async refreshIfStale(): Promise<void> {
    const c = this.cache();
    if (!c || this.now() - c.fetchedAt >= SCHEMA_REFRESH_MS) await this.refresh();
  }

  /** Fetches now (Refresh schema). Never throws: a failure keeps whatever copy there is. */
  async refresh(): Promise<{ ok: boolean; fetchedAt: number }> {
    const fail = () => ({ ok: false, fetchedAt: this.current().fetchedAt });
    if (!this.o.url) return fail();
    const old = this.cache();
    try {
      const res = await this.get(this.o.url, old?.etag ? { 'if-none-match': old.etag } : {});
      const fetchedAt = this.now();
      let next: Copy;
      if (res.status === 304 && old) {
        next = { ...old, fetchedAt };
      } else if (res.status === 200) {
        const text = await res.text();
        let schema: unknown;
        try { schema = JSON.parse(text); } catch { return fail(); }
        if (!isSchema(schema)) return fail();
        const etag = res.headers.get('etag');
        next = { schema, fetchedAt, ...(etag ? { etag } : {}) };
        fs.mkdirSync(this.o.dir, { recursive: true });
        writeAtomic(path.join(this.o.dir, `${NAME}.json`), text);
      } else {
        return fail();
      }
      writeAtomic(path.join(this.o.dir, `${NAME}.meta.json`), JSON.stringify({ etag: next.etag, fetchedAt }));
      this.cached = next;
      await this.refreshCatalog();
      return { ok: true, fetchedAt };
    } catch {
      return fail();
    }
  }

  /** `$defs.permissionRule.pattern` of the current copy, else the bundled copy's, else null. */
  rulePattern(): RegExp | null {
    return compile(this.current().schema) ?? compile(this.bundle()?.schema);
  }

  /** A schema found in the catalog for that kind, or null (none exists today, spec 3). */
  other(kind: OtherKind): object | null {
    const s = readJson(path.join(this.o.dir, `${kind}.json`));
    return isObject(s) ? s : null;
  }

  private get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.fetch(url, { redirect: 'follow', headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  }

  /** Caches the first catalog schema whose fileMatch covers each kind. Any failure leaves that kind as it was. */
  private async refreshCatalog(): Promise<void> {
    if (!this.o.catalogUrl) return;
    let entries: unknown;
    try {
      const res = await this.get(this.o.catalogUrl);
      entries = res.ok ? ((await res.json()) as Json).schemas : undefined;
    } catch { return; }
    if (!Array.isArray(entries)) return;
    for (const kind of Object.keys(SAMPLES) as OtherKind[]) {
      const entry = entries.find((e): e is Json => isObject(e) && Array.isArray(e.fileMatch) &&
        e.fileMatch.some((g) => typeof g === 'string' && covers(SAMPLES[kind], g)));
      if (typeof entry?.url !== 'string') continue;
      try {
        const res = await this.get(entry.url);
        const text = res.ok ? await res.text() : '';
        if (isObject(JSON.parse(text))) writeAtomic(path.join(this.o.dir, `${kind}.json`), text);
      } catch { /* keep what's there */ }
    }
  }
}
