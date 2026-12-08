// The composer typeahead's names (spec: composer typeahead): agents, skills and commands from ~/.claude, the session's
// project .claude and the enabled plugins. One shell command does the reading, the same here and on an SSH machine.
import path from 'node:path';
import type { CommandRunner, MachineId } from '../../shared/types';
import type { Mention, MentionSource } from '../../shared/mentions';

// Generous: a busy Mac or a slow SSM link takes seconds, and the composer serves the last list meanwhile.
const RUN_MS = 30_000;
/** Frontmatter lines read per file, and characters per line: enough for name and description, never a body. */
const MAX_LINES = 60;
const DESC_MAX = 200;

/**
 * Prints, for each agent, skill and command file, `@@F <path>` and its frontmatter lines (each after `|`), and stops at
 * the closing `---`: no file is read past it. $1: Claude's folder ('' on an SSH machine: $CLAUDE_CONFIG_DIR or
 * ~/.claude there); $2: the session's folder. Also prints installed_plugins.json (paths and versions) and, of each
 * settings file, only the `"name@marketplace": true|false` pairs of its enabledPlugins: nothing else in them leaves the file.
 */
export const MENTIONS_SH = `C=\${1:-\${CLAUDE_CONFIG_DIR:-$HOME/.claude}}; P=$2
A='FNR==1{print "@@F " FILENAME; if ($0 !~ /^---[ \\t\\r]*$/) nextfile; next} /^---[ \\t\\r]*$/ || FNR>${MAX_LINES} {nextfile} {print "|" substr($0,1,500)}'
scan() {
  [ -d "$1" ] || return 0
  find -L "$1/agents" "$1/commands" -maxdepth 4 -type f -name '*.md' -exec awk "$A" {} + 2>/dev/null
  find -L "$1/skills" -mindepth 2 -maxdepth 2 -type f -name SKILL.md -exec awk "$A" {} + 2>/dev/null
}
en() {
  [ -f "$2" ] || return 0
  echo "@@ENABLED $1"
  sed -n '/"enabledPlugins"[[:space:]]*:/,/}/p' "$2" | grep -oE '"[^"]*@[^"]*"[[:space:]]*:[[:space:]]*(true|false)' | sed 's/^/|/'
}
echo "@@USER $C"
scan "$C"
if [ -n "$P" ] && [ "$P/.claude" != "$C" ]; then echo "@@PROJECT $P/.claude"; scan "$P/.claude"; fi
en user "$C/settings.json"
if [ -n "$P" ]; then en project "$P/.claude/settings.json"; en local "$P/.claude/settings.local.json"; fi
I="$C/plugins/installed_plugins.json"
if [ -f "$I" ]; then
  echo "@@INSTALLED"; { head -n 20000 "$I"; echo; } | sed 's/^/|/'
  grep -o '"installPath"[[:space:]]*:[[:space:]]*"[^"]*"' "$I" | sed 's/.*"\\([^"]*\\)"$/\\1/' | sort -u | while IFS= read -r d; do scan "$d"; done
fi
exit 0`;

interface Scanned {
  user?: string;
  project?: string;
  enabled: Record<'user' | 'project' | 'local', string[]>;
  installed: string[];
  files: { path: string; lines: string[] }[];
}

function split(out: string): Scanned {
  const s: Scanned = { enabled: { user: [], project: [], local: [] }, installed: [], files: [] };
  let into: string[] | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('|')) {
      into?.push(line.slice(1));
      continue;
    }
    const [tag, ...rest] = line.split(' '), arg = rest.join(' ');
    if (tag === '@@F') {
      const f = { path: arg, lines: [] as string[] };
      s.files.push(f);
      into = f.lines;
    } else if (tag === '@@USER') (s.user = arg), (into = null);
    else if (tag === '@@PROJECT') (s.project = arg), (into = null);
    else if (tag === '@@ENABLED' && (arg === 'user' || arg === 'project' || arg === 'local')) into = s.enabled[arg];
    else if (tag === '@@INSTALLED') into = s.installed;
    else into = null;
  }
  return s;
}

/** A YAML scalar as plain text: quotes taken off, a block (`|`, `>`) folded onto one line. */
function scalar(first: string, rest: string[]): string {
  const v = first.trim();
  if (/^[|>][+-]?$/.test(v)) {
    const block: string[] = [];
    for (const l of rest) {
      if (l.trim() && !/^\s/.test(l)) break;
      block.push(l.trim());
    }
    return block.filter(Boolean).join(' ');
  }
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.replace(/^"|"$/g, '');
    }
  }
  if (v.startsWith("'")) return v.replace(/^'|'$/g, '').replace(/''/g, "'");
  return v;
}

/** `name` and `description` from frontmatter lines (between the `---`s); every other key is left alone. */
export function frontmatter(lines: string[]): { name?: string; description?: string } {
  const out: { name?: string; description?: string } = {};
  lines.forEach((l, i) => {
    const m = /^(name|description)\s*:(.*)$/.exec(l);
    if (m && out[m[1] as 'name'] === undefined) out[m[1] as 'name'] = scalar(m[2]!, lines.slice(i + 1));
  });
  return out;
}

/** The description's first line, cut at a word to fit one row. */
function oneLine(d: string | undefined): string {
  const first = (d ?? '').replace(/\\n/g, '\n').split('\n')[0]!.replace(/\s+/g, ' ').trim();
  if (first.length <= DESC_MAX) return first;
  const cut = first.slice(0, DESC_MAX), sp = cut.lastIndexOf(' ');
  return `${(sp > DESC_MAX / 2 ? cut.slice(0, sp) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

interface Installed {
  scope?: string;
  projectPath?: string;
  installPath?: string;
}

/** Each enabled plugin's install folder -> its name. Claude's rule: a user install applies anywhere, a project one in its folder. */
function plugins(s: Scanned, cwd: string): Map<string, string> {
  const on = new Map<string, boolean>();
  for (const where of ['user', 'project', 'local'] as const) // later files win, as Claude reads them
    for (const pair of s.enabled[where]) {
      const m = /^"([^"]+)"\s*:\s*(true|false)$/.exec(pair.trim());
      if (m) on.set(m[1]!, m[2] === 'true');
    }
  let list: Record<string, Installed[]> = {};
  try {
    const j = JSON.parse(s.installed.join('\n')) as { plugins?: Record<string, Installed[]> };
    list = j.plugins && typeof j.plugins === 'object' ? j.plugins : {};
  } catch {
    // no plugins, or a file being written right now
  }
  const out = new Map<string, string>();
  for (const [key, entries] of Object.entries(list)) {
    if (on.get(key) !== true || !Array.isArray(entries)) continue;
    const here = entries.find((e) => e.projectPath === cwd && e.installPath) ?? entries.find((e) => e.scope === 'user' && e.installPath);
    if (here?.installPath) out.set(here.installPath.replace(/\/+$/, ''), key.split('@')[0]!);
  }
  return out;
}

/** The scan's output as typeahead names: agents, then skills and commands, the first of each name kept (project, user, plugin). */
export function parseMentions(out: string, cwd: string): Mention[] {
  const s = split(out);
  const bases: { dir: string; source: MentionSource; plugin?: string }[] = [];
  if (s.project) bases.push({ dir: s.project, source: 'project' });
  if (s.user) bases.push({ dir: s.user, source: 'user' });
  for (const [dir, plugin] of plugins(s, cwd)) bases.push({ dir, source: 'plugin', plugin });
  bases.sort((a, b) => b.dir.length - a.dir.length); // a plugin inside ~/.claude matches its own folder first
  const found: Mention[] = [];
  for (const f of s.files) {
    const base = bases.find((b) => f.path.startsWith(`${b.dir}/`));
    if (!base) continue; // a plugin that isn't enabled here
    const rel = f.path.slice(base.dir.length + 1).split('/');
    const fm = frontmatter(f.lines);
    const scoped = (n: string) => (base.plugin ? `${base.plugin}:${n}` : n);
    const stem = (p: string) => p.replace(/\.md$/i, '');
    let kind: Mention['kind'], name: string | undefined;
    if (rel[0] === 'agents') {
      kind = 'agent';
      // Plugin subfolders are part of the name; elsewhere only `name` names an agent (a file without one isn't one).
      name = base.plugin ? scoped([...rel.slice(1, -1), fm.name || stem(rel.at(-1)!)].join(':')) : fm.name;
    } else if (rel[0] === 'skills' && rel.length === 3) {
      kind = 'skill';
      name = scoped(fm.name || rel[1]!);
    } else if (rel[0] === 'commands') {
      kind = 'command';
      name = scoped(rel.slice(1).map(stem).join(':')); // frontend/component.md is frontend:component
    } else continue;
    if (!name || /\s/.test(name)) continue;
    found.push({ kind, name, source: base.source, ...(base.plugin && { plugin: base.plugin }), description: oneLine(fm.description) });
  }
  const rank: Record<MentionSource, number> = { project: 0, user: 1, plugin: 2 };
  const seen = new Set<string>();
  return found
    .sort((a, b) => rank[a.source] - rank[b.source])
    .filter((m) => {
      const k = `${m.kind === 'agent' ? 'a' : 's'}|${m.name}`; // a skill and a command of one name: the first wins
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Runs the scan on the runner's machine. Locally `claudeDir` is Switchboard's own idea of ~/.claude. */
export async function scanMentions(runner: CommandRunner, cwd: string, claudeDir?: string): Promise<Mention[]> {
  const dir = runner.machine === 'local' ? claudeDir ?? '' : '';
  const r = await runner.run(['sh', '-c', MENTIONS_SH, 'sh', dir, cwd], { timeoutMs: RUN_MS });
  if (r.code !== 0) throw new Error(`Couldn't list agents and skills: ${r.stderr.trim() || `exit ${r.code}`}`);
  return parseMentions(r.stdout, cwd);
}

const FRESH_MS: Record<'local' | 'remote', number> = { local: 10_000, remote: 120_000 };

/**
 * Scans cached per machine and folder. A list older than FRESH_MS is scanned again when asked for (the composer asks
 * as it opens and as a typeahead opens); while that runs, the old list is served. Calls for one key share a scan.
 */
export class MentionCache {
  private entries = new Map<string, { at: number; list: Mention[] }>();
  private running = new Map<string, Promise<Mention[]>>();

  private deps: { runner(m: MachineId): CommandRunner | undefined; claudeDir?: string; now(): number };

  constructor(deps: MentionCache['deps']) {
    this.deps = deps;
  }

  async list(machine: MachineId, cwd: string): Promise<Mention[]> {
    const key = `${machine}\n${path.posix.normalize(cwd || '/')}`;
    const had = this.entries.get(key);
    if (had && this.deps.now() - had.at < FRESH_MS[machine === 'local' ? 'local' : 'remote']) return had.list;
    const scan = this.running.get(key) ?? this.start(key, machine, cwd);
    return had ? had.list : scan; // stale: the old list now, the new one next time
  }

  private start(key: string, machine: MachineId, cwd: string): Promise<Mention[]> {
    const runner = this.deps.runner(machine);
    const p = (runner ? scanMentions(runner, cwd, this.deps.claudeDir) : Promise.resolve([]))
      .then((list) => {
        this.entries.set(key, { at: this.deps.now(), list });
        return list;
      })
      .catch((e: unknown) => {
        console.error(e);
        return this.entries.get(key)?.list ?? []; // offline, or slow: nothing new to offer
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }
}
