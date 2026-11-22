import { resolve } from 'node:path';
import type { ToolUse } from '../transcript/parse';

/**
 * Claude Code's permission rules, matched against tool uses read from transcripts (spec 5.6, 5.7).
 *
 * Confirmed on 2026-11-21 against https://code.claude.com/docs/en/permissions (the rule syntax moved there from
 * settings#permission-rule-syntax) and https://code.claude.com/docs/en/tools-reference ("Permission required"):
 * - Bash: `*` matches any text; `P *` and `P:*` also match bare `P` when that trailing `*` is the only one;
 *   `:*` counts only at the end. Separators are `&&`, `||`, `;`, `|`, `|&`, `&` and newlines. Every part needs
 *   an allow; a deny or ask applies when any part matches. A dangling `&&` or `||` is unparseable, so no
 *   specifier rule allows it.
 * - Paths: `//x` absolute, `~/x` home, `/x` and `./x` and `x` under the project, gitignore-style (a pattern
 *   with no `/` matches at any depth). Edit rules apply to every editing tool and Read rules to the search
 *   tools; `Write(path)`, `Glob(path)` and `Grep(path)` rules match nothing.
 * - WebFetch: `domain:` against the hostname, case-insensitive, a trailing `.` ignored; `*.x` matches
 *   subdomains at any depth but not `x`; any other `*` stays within one label; `domain:*` matches all.
 * - MCP: `mcp__s` and `mcp__s__*` match the server's tools; globs after `mcp__s__`; an `mcp__` rule with
 *   parentheses is skipped by Claude Code, so it matches nothing.
 * - Wrappers: Claude Code strips `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin`, `noglob`, bare
 *   `xargs` and safe env assignments before matching; deny and ask match past any assignment. A relative
 *   `dir/**` deny or ask matches that folder at any depth. A user file's `/x` anchors at `~/.claude`.
 * Two strengths, so every gap errs safe (rechecked 2026-11-22):
 * - strict, for uses that ran: no wrapper stripping, so coverage is undercounted, never overclaimed;
 * - loose (`ruleReaches`), for rejected uses and for deny and ask: any part, every word-suffix after a wrapper or
 *   assignment, and `dir/**` at any depth. A superset of Claude Code's matching, so a suggested allow that would
 *   let a rejected use through is always caught.
 * ponytail: not modelled, each a known gap that only undercounts: Bash's built-in read-only commands, nested
 * subshells, `Tool(param:value)` rules and `!` negations (both match nothing).
 */

export interface ToolUseRecord {
  tool: string;
  command?: string; // Bash, PowerShell
  path?: string; // absolute: Read/Edit/Write/MultiEdit (file_path), NotebookEdit (notebook_path), Glob/Grep/LS (path)
  domain?: string; // WebFetch: the URL's hostname
  arg?: string; // Agent: subagent_type; Skill: skill
  outcome: 'ran' | 'rejected' | 'unknown';
  mode?: string;
  sessionId: string;
  ts: number;
}
export interface MatchCtx {
  project: string;
  home: string;
}
export interface Lists {
  allow: string[];
  deny: string[];
  ask: string[];
}

export const SHELL = new Set(['Bash', 'PowerShell']);
export const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const READS = new Set(['Read', 'Glob', 'Grep', 'LS']);
/** Tools whose path rules Claude Code accepts but never matches. */
const NO_PATH_RULES = new Set(['Write', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'LS']);
/**
 * Never prompt (tools-reference "Permission required: No"), plus ExitPlanMode: the docs mark it "Yes", but that
 * prompt is plan approval, which no rule should skip. Read, Glob, Grep and LS are handled by path.
 */
const NO_PROMPT = new Set([
  'Agent', 'AskUserQuestion', 'CronCreate', 'CronDelete', 'CronList', 'EndConversation', 'EnterPlanMode',
  'ExitPlanMode', 'ExitWorktree', 'ListAgents', 'ListMcpResourcesTool', 'ListPlugins', 'ListSkills', 'LSP',
  'propose_skills', 'PushNotification', 'ReadMcpResourceTool', 'RemoteTrigger', 'ReportFindings',
  'ScheduleWakeup', 'SearchPlugins', 'SearchSkills', 'SendFeedback', 'SendMessage', 'SendUserFile',
  'SubagentHandback', 'SuggestPluginInstall', 'SuggestSkills', 'TaskCreate', 'TaskGet', 'TaskList',
  'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers'
]);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export function toolUseRecord(
  u: ToolUse,
  cwd: string,
  outcome: ToolUseRecord['outcome'],
  mode: string | undefined,
  sessionId: string,
  ts: number
): ToolUseRecord {
  const r: ToolUseRecord = { tool: u.name, outcome, mode, sessionId, ts };
  const i = u.input ?? {};
  const abs = (p: string | undefined) => (p === undefined ? undefined : resolve(cwd, p));
  if (SHELL.has(u.name)) r.command = str(i.command);
  else if (u.name === 'NotebookEdit') r.path = abs(str(i.notebook_path));
  else if (u.name === 'Glob' || u.name === 'Grep' || u.name === 'LS') r.path = abs(str(i.path)) ?? cwd;
  else if (EDITS.has(u.name) || u.name === 'Read') r.path = abs(str(i.file_path));
  else if (u.name === 'WebFetch') {
    try {
      r.domain = new URL(String(i.url)).hostname.toLowerCase().replace(/\.$/, '') || undefined;
    } catch {
      // not a URL: only a bare WebFetch rule matches it
    }
  } else if (u.name === 'Agent') r.arg = str(i.subagent_type);
  else if (u.name === 'Skill') r.arg = str(i.skill);
  for (const k of ['command', 'path', 'domain', 'arg', 'mode'] as const) if (r[k] === undefined) delete r[k];
  return r;
}

export function listsOf(settings: unknown): Lists {
  const p = (settings as { permissions?: Record<string, unknown> } | null)?.permissions;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return { allow: list(p?.allow), deny: list(p?.deny), ask: list(p?.ask) };
}

export function parseRule(rule: string): { tool: string; spec?: string } | null {
  const m = /^([A-Za-z0-9_*-]+)(?:\((.+)\))?$/s.exec(rule);
  if (!m) return null;
  return m[2] === undefined ? { tool: m[1] } : { tool: m[1], spec: m[2] };
}

const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** A gitignore-style glob on an absolute path: `**` crosses folders, `*`, `?` and `[...]` stay in one, all match dotfiles. */
function globMatches(p: string, pattern: string): boolean {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const close = c === '[' ? pattern.indexOf(']', i + 2) : -1;
    if (c === '*' && pattern[i + 1] === '*') {
      i++;
      if (pattern[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (close > 0) {
      re += `[${pattern.slice(i + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
      i = close;
    } else re += escape(c);
  }
  try {
    return new RegExp(`^${re}$`).test(p);
  } catch {
    return false; // not usable as a pattern: approves nothing
  }
}

/** Claude Code's wrappers, and a leading `VAR=value`: it matches the command after them. */
const WRAPPER = /^(?:timeout|time|nice|nohup|stdbuf|command|builtin|noglob|xargs|[A-Za-z_]\w*=\S*)$/;
/** The command, plus every word-suffix after a leading wrapper or assignment: more than Claude Code strips, never less. */
function looseForms(command: string): string[] {
  const words = command.split(/\s+/);
  if (!WRAPPER.test(words[0])) return [command];
  return [command, ...words.slice(1).map((_, i) => words.slice(i + 1).join(' '))];
}

/** A Bash-style pattern: `*` is any text; `P *` and `P:*` also match `P` when that is the only `*`. */
function wildcard(spec: string, text: string): boolean {
  const p = spec.endsWith(':*') ? `${spec.slice(0, -2)} *` : spec;
  const re = new RegExp(`^${p.split('*').map(escape).join('[\\s\\S]*')}$`);
  if (re.test(text)) return true;
  return p.endsWith(' *') && p.indexOf('*') === p.length - 1 && text === p.slice(0, -2);
}

function domainMatches(spec: string, host: string): boolean {
  const d = spec.toLowerCase().replace(/\.$/, '');
  if (d === '*') return true;
  if (d.startsWith('*.')) return host.endsWith(d.slice(1));
  return new RegExp(`^${d.split('*').map(escape).join('[^.]*')}$`).test(host);
}

function absPattern(spec: string, ctx: MatchCtx, loose = false): string {
  if (spec.startsWith('//')) return spec.slice(1);
  if (spec.startsWith('~/')) return `${ctx.home}/${spec.slice(2)}`;
  if (spec.startsWith('/')) return `${ctx.project}${spec}`;
  const rel = spec.startsWith('./') ? spec.slice(2) : spec;
  const anyDepth = !rel.replace(/\/$/, '').includes('/') || (loose && !spec.startsWith('./') && /^[^/*]+\/\*\*$/.test(rel));
  return anyDepth ? `${ctx.project}/**/${rel}` : `${ctx.project}/${rel}`;
}

function mcpMatches(rule: string, tool: string): boolean {
  if (rule.includes('*')) return new RegExp(`^${rule.split('*').map(escape).join('.*')}$`).test(tool);
  return tool === rule || (rule.split('__').length === 2 && tool.startsWith(`${rule}__`));
}

/** One rule against one use; a shell use here is a single command, never compound. `loose`: see the header. */
function matchOne(r: { tool: string; spec?: string }, use: ToolUseRecord, ctx: MatchCtx, loose = false): boolean {
  if (r.tool.startsWith('mcp__')) return r.spec === undefined && mcpMatches(r.tool, use.tool);
  const family = r.tool === 'Edit' ? EDITS : r.tool === 'Read' ? READS : null;
  if (family ? !family.has(use.tool) : r.tool !== use.tool) return false;
  if (r.spec === undefined || r.spec === '*') return true;
  if (NO_PATH_RULES.has(r.tool)) return false;
  if (SHELL.has(r.tool)) {
    const spec = r.spec;
    return use.command !== undefined && (loose ? looseForms(use.command.trim()) : [use.command.trim()]).some((c) => wildcard(spec, c));
  }
  if (family) return use.path !== undefined && globMatches(use.path, absPattern(r.spec, ctx, loose));
  if (r.tool === 'WebFetch') return r.spec.startsWith('domain:') && use.domain !== undefined && domainMatches(r.spec.slice(7), use.domain);
  if (r.tool === 'Agent' || r.tool === 'Skill') return use.arg !== undefined && wildcard(r.spec, use.arg);
  return false;
}

/** A shell use split into one use per part; `[]` when it can't be parsed. Other uses are themselves. */
function parts(use: ToolUseRecord): ToolUseRecord[] {
  if (!SHELL.has(use.tool) || use.command === undefined) return [use];
  return splitCompound(use.command).map((command) => ({ ...use, command }));
}

const isBare = (r: { spec?: string }) => r.spec === undefined || r.spec === '*';

/** For a rejected use, the same as `ruleReaches`: whether the rule could have let it through, or blocks it. */
export function ruleMatches(rule: string, use: ToolUseRecord, ctx: MatchCtx): boolean {
  return anyRuleMatches([rule], use, ctx);
}

/** Every part of a compound command matched by some rule (a different one per part is fine). A rejected use: any part, loosely. */
export function anyRuleMatches(rules: string[], use: ToolUseRecord, ctx: MatchCtx): boolean {
  return use.outcome === 'rejected' ? anyPartMatches(rules, use, ctx) : everyPartMatches(rules, use, ctx);
}

/** Strict: how allow rules apply. */
function everyPartMatches(rules: string[], use: ToolUseRecord, ctx: MatchCtx): boolean {
  const parsed = rules.map(parseRule).filter((r) => r !== null);
  if (parsed.some((r) => isBare(r) && matchOne(r, use, ctx))) return true;
  const ps = parts(use);
  return ps.length > 0 && ps.every((p) => parsed.some((r) => matchOne(r, p, ctx)));
}

/** Some part matched by some rule, loosely: how deny and ask apply, and the check against rejected uses. */
function anyPartMatches(rules: string[], use: ToolUseRecord, ctx: MatchCtx): boolean {
  const parsed = rules.map(parseRule).filter((r) => r !== null);
  const ps = parts(use);
  return [use, ...ps].some((p) => parsed.some((r) => matchOne(r, p, ctx, true)));
}

/** Whether the rule reaches any part of the use, loosely (see the header): for deny counts and rejected uses. */
export function ruleReaches(rule: string, use: ToolUseRecord, ctx: MatchCtx): boolean {
  return anyPartMatches([rule], use, ctx);
}

/** A user file's `/x` path rule anchors at `~/.claude`, not the project. */
const userAnchored = (rule: string) => rule.replace(/^((?:Read|Edit)\()\/(?!\/)/, '$1~/.claude/');

/**
 * Every use `b` matches, `a` matches: `b`'s specifier is read literally, so its `*` is a character `a`'s `*` can match.
 * ponytail: covering is approximate for patterns with several wildcards; it only feeds duplicate and covered checks,
 * where a miss leaves a redundant rule in place.
 */
export function ruleCovers(a: string, b: string): boolean {
  const ra = parseRule(a);
  const rb = parseRule(b);
  if (!ra || !rb) return false;
  if (!isBare(ra) && isBare(rb) && !rb.tool.startsWith('mcp__')) return false;
  const ctx = { project: '/p', home: '/h' };
  const s = rb.spec?.endsWith(':*') ? `${rb.spec.slice(0, -2)} *` : rb.spec;
  const use: ToolUseRecord = { tool: rb.tool, outcome: 'ran', sessionId: '', ts: 0 };
  if (s !== undefined) {
    if (SHELL.has(rb.tool)) use.command = s;
    else if (EDITS.has(rb.tool) || READS.has(rb.tool)) use.path = absPattern(s, ctx);
    else if (rb.tool === 'WebFetch') use.domain = s.replace(/^domain:/, '').toLowerCase();
    else use.arg = s;
  }
  return matchOne(ra, use, ctx);
}

/** Claude Code's order: a deny in any layer wins, then ask, then allow. `null` means it would prompt. */
export function decide(
  use: ToolUseRecord,
  layers: { managed: Lists | null; local: Lists; project: Lists; user: Lists },
  ctx: MatchCtx
): 'deny' | 'ask' | 'allow' | null {
  const user = { allow: layers.user.allow.map(userAnchored), deny: layers.user.deny.map(userAnchored), ask: layers.user.ask.map(userAnchored) };
  const all = [layers.managed, layers.local, layers.project, user].filter((l) => l !== null);
  if (anyPartMatches(all.flatMap((l) => l.deny), use, ctx)) return 'deny';
  if (anyPartMatches(all.flatMap((l) => l.ask), use, ctx)) return 'ask';
  if (everyPartMatches(all.flatMap((l) => l.allow), use, ctx)) return 'allow';
  return null;
}

/** Whether Claude Code would prompt for this use in default mode with no rules. */
export function promptWorthy(use: ToolUseRecord, ctx: MatchCtx): boolean {
  if (NO_PROMPT.has(use.tool)) return false;
  if (READS.has(use.tool) && use.path !== undefined) {
    return !(use.path === ctx.project || use.path.startsWith(`${ctx.project}/`));
  }
  return true;
}

/**
 * The parts of a compound command, split on `&&`, `||`, `;`, `|`, `|&`, `&` and newlines outside quotes.
 * `&` next to `>` or `<` is a redirection (`2>&1`, `&>`). `[]` when `&&` or `||` has nothing after it.
 */
export function splitCompound(command: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let dangling = false;
  const cut = (needsMore: boolean) => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
    dangling = needsMore;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const n = command[i + 1];
    if (quote) {
      if (c === '\\' && quote === '"' && n !== undefined) cur += c + command[++i];
      else {
        if (c === quote) quote = null;
        cur += c;
      }
    } else if (c === '\\' && n !== undefined) cur += c + command[++i];
    else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if ((c === '&' && n === '&') || (c === '|' && n === '|')) {
      cut(true);
      i++;
    } else if (c === '|' && n === '&') {
      cut(false);
      i++;
    } else if (c === '&' && (n === '>' || command[i - 1] === '>' || command[i - 1] === '<')) cur += c;
    else if (c === ';' || c === '|' || c === '&' || c === '\n') cut(false);
    else cur += c;
  }
  if (dangling && !cur.trim()) return [];
  cut(false);
  return out;
}
