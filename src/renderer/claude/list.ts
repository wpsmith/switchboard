// The Claude settings file list (spec 5.1, plan Task 8): the groups the screen draws, filtered by the search box,
// and which of a project's files the gear opens. Pure: no DOM.
import type { SettingsFileRef } from '../../shared/claude-settings';

export interface FileGroup { heading: string; project?: { cwd: string; name: string; ended: boolean }; files: SettingsFileRef[] }

const HEADING: Partial<Record<SettingsFileRef['scope'], string>> = {
  managed: 'Organisation',
  user: 'User',
  project: 'Projects',
  desktop: 'Claude Desktop',
  'desktop-mcp': 'MCP servers (Claude Desktop)'
};
const ORDER = Object.keys(HEADING);

/** The refs in group order (one group per project folder), keeping those whose label, path or project name holds `q`. */
export function groupFiles(refs: SettingsFileRef[], q: string): FileGroup[] {
  const needle = q.trim().toLowerCase();
  const hit = (r: SettingsFileRef) => !needle || [r.label, r.path, r.project?.name ?? ''].some((s) => s.toLowerCase().includes(needle));
  const groups: FileGroup[] = [];
  const sorted = refs.filter((r) => HEADING[r.scope]).sort((a, b) => ORDER.indexOf(a.scope) - ORDER.indexOf(b.scope));
  for (const r of sorted) {
    const heading = HEADING[r.scope]!;
    let g = groups.find((x) => x.heading === heading && x.project?.cwd === r.project?.cwd);
    if (!g) groups.push((g = { heading, ...(r.project ? { project: r.project } : {}), files: [] }));
    if (hit(r)) g.files.push(r);
  }
  return groups.filter((g) => g.files.length);
}

/** The gear's file: settings.local.json if it exists, then settings.json; else the project, to create one. */
export function pickProjectFile(refs: SettingsFileRef[], cwd: string): { path: string } | { project: string } {
  const mine = refs.filter((r) => r.project?.cwd === cwd && r.exists);
  const f = mine.find((r) => r.kind === 'claude-local') ?? mine.find((r) => r.kind === 'claude-project');
  return f ? { path: f.path } : { project: cwd };
}
