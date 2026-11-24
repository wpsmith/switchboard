// The settings file list (spec 5.1): which Claude files exist on this Mac. Listing checks existence only;
// the one file it reads is Claude Desktop's _meta.json, for the configurations' names.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppPaths } from '../app-paths';
import type { SettingsFileRef, SettingsProvider } from '../../shared/claude-settings';
import type { MachineId, Session } from '../../shared/types';

type Project = NonNullable<SettingsFileRef['project']>;

const SCOPE_ORDER: SettingsFileRef['scope'][] = ['managed', 'user', 'project', 'desktop', 'desktop-mcp', 'switchboard'];
const PROJECT_FILES = [
  { rel: '.claude/settings.json', kind: 'claude-project', subtitle: 'Shared: usually checked in' },
  { rel: '.claude/settings.local.json', kind: 'claude-local', subtitle: 'Only you' },
  { rel: '.mcp.json', kind: 'project-mcp', subtitle: 'MCP servers: usually checked in' }
] as const;

const tilde = (p: string) => (p.startsWith(os.homedir() + '/') ? '~' + p.slice(os.homedir().length) : p);

/** Distinct local folders, ended and trashed agents included; each named after its most recently active agent. */
export function projectsOf(sessions: Session[]): Project[] {
  const by = new Map<string, Session[]>();
  for (const s of sessions) if (s.machine === 'local') by.set(s.cwd, [...(by.get(s.cwd) ?? []), s]);
  return [...by].map(([cwd, ss]) => ({
    cwd,
    name: ss.reduce((a, b) => (b.lastActivity > a.lastActivity ? b : a)).name,
    ended: ss.every((s) => !!s.trashedAt || s.status === 'ended')
  }));
}

export function claudeCodeProvider(o: { paths: AppPaths; sessions: () => Promise<Session[]>; exists?: (p: string) => boolean }): SettingsProvider {
  const exists = o.exists ?? fs.existsSync;
  const base = { provider: 'claude-code', machine: 'local', format: 'json', readOnly: false } as const;
  return {
    id: 'claude-code',
    label: 'Claude Code',
    async list(machine: MachineId) {
      if (machine !== 'local') return [];
      const refs: SettingsFileRef[] = [];
      const managed = o.paths.claudeManaged;
      if (exists(managed)) {
        refs.push({ ...base, path: managed, kind: 'managed', scope: 'managed', label: path.basename(managed), subtitle: 'Set by your organisation — read only', readOnly: true, exists: true });
      }
      const user = o.paths.claudeSettings;
      refs.push({ ...base, path: user, kind: 'claude-user', scope: 'user', label: path.basename(user), subtitle: tilde(user), exists: exists(user) });
      const projects = projectsOf(await o.sessions()).sort((a, b) => a.name.localeCompare(b.name) || a.cwd.localeCompare(b.cwd));
      for (const project of projects) {
        for (const f of PROJECT_FILES) {
          const p = path.join(project.cwd, f.rel);
          refs.push({ ...base, path: p, kind: f.kind, scope: 'project', label: path.basename(p), subtitle: f.subtitle, exists: exists(p), project });
        }
      }
      return refs;
    },
    schemaFor: async () => null // ClaudeSettingsService picks the schema by kind (service.ts)
  };
}

export function claudeDesktopProvider(o: { paths: AppPaths; exists?: (p: string) => boolean; readJson?: (p: string) => unknown }): SettingsProvider {
  const exists = o.exists ?? fs.existsSync;
  const readJson = o.readJson ?? ((p: string) => JSON.parse(fs.readFileSync(p, 'utf8')) as unknown);
  const base = { provider: 'claude-desktop', machine: 'local', format: 'json', readOnly: false } as const;
  return {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    async list(machine: MachineId) {
      if (machine !== 'local') return [];
      const refs: SettingsFileRef[] = [];
      const dir = o.paths.desktopConfigLibrary;
      let meta: unknown = null;
      try {
        meta = readJson(path.join(dir, '_meta.json'));
      } catch {
        // No folder, or a _meta.json that doesn't read: the group is hidden.
      }
      const m = (meta ?? {}) as { appliedId?: unknown; entries?: unknown };
      for (const e of Array.isArray(m.entries) ? (m.entries as { id?: unknown; name?: unknown }[]) : []) {
        // The id becomes a file name: only a plain name, never a path.
        if (typeof e?.id !== 'string' || typeof e.name !== 'string' || !/^[\w-]+$/.test(e.id)) continue;
        const p = path.join(dir, `${e.id}.json`);
        refs.push({ ...base, path: p, kind: 'claude-desktop', scope: 'desktop', label: e.name, subtitle: `${e.id}.json`, exists: exists(p), applied: e.id === m.appliedId });
      }
      const mcp = o.paths.desktopMcp;
      if (exists(mcp)) {
        refs.push({ ...base, path: mcp, kind: 'desktop-mcp', scope: 'desktop-mcp', label: path.basename(mcp), subtitle: tilde(path.dirname(mcp)) + '/', exists: true });
      }
      return refs;
    },
    schemaFor: async () => null
  };
}

/** Every provider's files, in group order: managed, user, projects, Desktop configurations, Desktop MCP. */
export async function listSettingsFiles(providers: SettingsProvider[]): Promise<SettingsFileRef[]> {
  const all = (await Promise.all(providers.map((p) => p.list('local')))).flat();
  return all.sort((a, b) => SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope)); // stable: each group keeps its order
}
