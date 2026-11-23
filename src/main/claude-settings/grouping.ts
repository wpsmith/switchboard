import { posix } from 'node:path';
import type { Risk } from '../../shared/claude-settings';
import { EDITS, READS, SHELL, parseRule, splitCompound, type Lists, type MatchCtx, type ToolUseRecord } from './rules';

/**
 * Rules from uses without a model (spec 5.6, 5.8): prefix grouping, the risk floor every rule is held to, and the
 * rules never offered whatever suggests them.
 */

export type RuleForm = ':*' | ' *';
export interface Proposal {
  rule: string;
  list: 'allow' | 'deny';
  covers: number[];
  risk?: Risk;
  what?: string;
}

/** The form the lists use most; a tie, or neither, gives `:*`. */
export function ruleForm(l: Lists): RuleForm {
  const all = [...l.allow, ...l.deny, ...l.ask];
  const count = (re: RegExp) => all.filter((r) => re.test(r)).length;
  return count(/ \*\)$/) > count(/:\*\)$/) ? ' *' : ':*';
}

const SUBCOMMAND = /^[a-z][a-z0-9-]*$/;
const inside = (p: string, dir: string) => !!dir && p.startsWith(`${dir}/`);

/**
 * One rule per group of uses; `covers` holds the indexes of the uses each takes. Rejected uses give `deny`.
 * - Bash: the first word, plus the second when it's a subcommand. A compound use goes under each part's rule.
 * - Paths: `Edit` for every editing tool and `Read` for the search tools (their own path rules match nothing).
 *   Each top-level folder under the project, home or `/` gets its deepest common folder, so edits under src/ and
 *   tests/ give two rules rather than one for the whole project; a file directly in the project is given exactly.
 * - WebFetch per domain, MCP per tool, Agent and Skill per argument, any other tool by name.
 */
export function prefixGroup(uses: ToolUseRecord[], form: RuleForm, ctx: MatchCtx): Proposal[] {
  const groups = new Map<string, Proposal & { dirs?: string[][]; base?: string }>();
  const add = (key: string, rule: string, list: Proposal['list'], i: number) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { rule, list, covers: [] }));
    if (!g.covers.includes(i)) g.covers.push(i);
    return g;
  };
  uses.forEach((u, i) => {
    const list = u.outcome === 'rejected' ? 'deny' : 'allow';
    const one = (rule: string) => add(`${list}\0${rule}`, rule, list, i);
    if (SHELL.has(u.tool)) {
      for (const part of splitCompound(u.command ?? '')) {
        const [w1, w2] = part.split(/\s+/);
        one(`${u.tool}(${w2 !== undefined && SUBCOMMAND.test(w2) ? `${w1} ${w2}` : w1}${form})`);
      }
    } else if (EDITS.has(u.tool) || READS.has(u.tool)) {
      if (!u.path) return;
      const family = EDITS.has(u.tool) ? 'Edit' : 'Read';
      const anchor = inside(u.path, ctx.project) ? ctx.project : inside(u.path, ctx.home) ? ctx.home : '';
      const segs = u.path.slice(anchor.length).split('/').filter(Boolean);
      if (!segs.length) return;
      const rel = anchor === ctx.project;
      if (segs.length === 1) {
        // A file directly under the anchor: exactly that file.
        one(`${family}(/${rel ? segs[0] : `${anchor}/${segs[0]}`})`);
        return;
      }
      const g = add(`${list}\0${family}\0${anchor}\0${segs[0]}/`, '', list, i);
      g.base = rel ? '' : `/${anchor}/`;
      (g.dirs ??= []).push(segs.slice(0, -1));
      g.rule = `${family}(${g.base}${commonPrefix(g.dirs).join('/')}/**)`;
    } else if (u.tool === 'WebFetch') {
      if (u.domain) one(`WebFetch(domain:${u.domain})`);
    } else if (u.tool === 'Agent' || u.tool === 'Skill') {
      if (u.arg) one(`${u.tool}(${u.arg})`);
    } else one(u.tool);
  });
  return [...groups.values()].map(({ rule, list, covers }) => ({ rule, list, covers }));
}

function commonPrefix(lists: string[][]): string[] {
  const out = [...lists[0]];
  for (const l of lists) {
    let k = 0;
    while (k < out.length && out[k] === l[k]) k++;
    out.length = k;
  }
  return out;
}

const HIGH = new Set(['bash', 'sh', 'zsh', 'python', 'python3', 'node', 'npx', 'eval', 'env', 'xargs', 'sudo', 'curl', 'wget', 'ssh', 'scp', 'rm']);

/** Whether a path rule's pattern reaches outside the project. */
function outside(spec: string, ctx: MatchCtx): boolean {
  if (!spec.startsWith('//') && !spec.startsWith('~/')) return posix.normalize(spec.replace(/^\.?\//, '')).startsWith('..');
  const abs = posix.normalize(spec.startsWith('//') ? spec.slice(1) : `${ctx.home}/${spec.slice(2)}`);
  return !(abs === ctx.project || inside(abs, ctx.project));
}

/** The lowest risk a rule can carry: a model may raise it, never lower it. */
export function riskFloor(rule: string, ctx: MatchCtx): Risk {
  const r = parseRule(rule);
  const bare = !r || r.spec === undefined || r.spec === '*';
  if (r && SHELL.has(r.tool)) {
    if (bare) return 'high';
    const first = r.spec!.replace(/:\*$/, '').trim().split(/\s+/)[0];
    if (HIGH.has(first.split('/').pop()!)) return 'high';
  }
  if (r && EDITS.has(r.tool) && (bare || outside(r.spec!, ctx))) return 'high';
  return rule.includes('*') ? 'medium' : 'low';
}

const WHOLE_TOOL = new Set(['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'Read']);
const ANY_PATH = new Set(['**', '/**', '//**', '~/**', './**']);

/** Rules never offered, whatever suggests them: whole tools, the whole disk, whole MCP servers, and non-rules. */
export function neverSuggest(rule: string): boolean {
  const r = parseRule(rule);
  if (!r) return true;
  if (r.tool.startsWith('mcp__')) {
    // Switchboard can't see a server's tools, so only a named tool is ever offered.
    const [, server, ...tool] = r.tool.split('__');
    return r.spec !== undefined || !server || server.includes('*') || !tool.join('__').replace(/\*/g, '');
  }
  if (r.tool.includes('*')) return true;
  if (WHOLE_TOOL.has(r.tool) && (r.spec === undefined || /^[\s:*]*$/.test(r.spec))) return true;
  if ((EDITS.has(r.tool) || READS.has(r.tool)) && r.spec !== undefined && ANY_PATH.has(r.spec)) return true;
  return r.tool === 'WebFetch' && /^domain:\*\.?$/i.test(r.spec ?? '');
}

/** The one-line "what this lets Claude do", from the rule alone. */
export function whatItAllows(rule: string): string {
  const r = parseRule(rule);
  const s = r?.spec;
  if (!r) return `Lets Claude use ${rule}.`;
  if (SHELL.has(r.tool) && s !== undefined) {
    const m = /^(.*?)(?::\*| \*)$/.exec(s);
    if (m && !m[1].includes('*')) return `Lets Claude run any command starting with ${m[1]}.`;
    return s.includes('*') ? `Lets Claude run any command matching ${s}.` : `Lets Claude run exactly ${s}.`;
  }
  if ((r.tool === 'Edit' || r.tool === 'Read') && s !== undefined) {
    const verb = r.tool === 'Edit' ? 'edit' : 'read';
    const p = s.replace(/^\/\//, '/');
    return p.endsWith('/**') ? `Lets Claude ${verb} files under ${p.slice(0, -2)}.` : `Lets Claude ${verb} ${p}.`;
  }
  if (r.tool === 'WebFetch' && s?.startsWith('domain:')) return `Lets Claude fetch pages on ${s.slice(7)}.`;
  if (r.tool.startsWith('mcp__') && s === undefined) {
    const [, server, ...tool] = r.tool.split('__');
    if (tool.length) return `Lets Claude use ${tool.join('__')} from the ${server} MCP server.`;
  }
  if (r.tool === 'Agent' && s) return `Lets Claude start the ${s} agent.`;
  if (r.tool === 'Skill' && s) return `Lets Claude use the ${s} skill.`;
  return `Lets Claude use ${rule}.`;
}
