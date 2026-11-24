import type { Insights, Risk, Suggestion } from '../../shared/claude-settings';
import { lineOfString } from '../config/jsonc';
import { neverSuggest, prefixGroup, riskFloor, ruleForm, whatItAllows, type Proposal } from './grouping';
import {
  EDITS, SHELL, decide, listsOf, promptWorthy, ruleCovers, ruleMatches, ruleReaches, splitCompound,
  type Lists, type MatchCtx, type ToolUseRecord
} from './rules';

/**
 * Deterministic permission insights (spec 5.6–5.9): what to allow, deny and clean up in a project file, and what
 * to promote, remove, or look at in the user file. Settings files give only their `permissions` lists.
 */

export const UNUSED_DAYS = 90;
const DAY = 86_400_000;
const MANAGED_ONLY = "Your organisation's rules are the only ones Claude uses here.";
const LISTS = ['allow', 'deny', 'ask'] as const;
const EMPTY: Lists = { allow: [], deny: [], ask: [] };
const RANK: Record<Risk, number> = { low: 0, medium: 1, high: 2 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
const day = (t: number) => {
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const overlaps = (a: string, b: string) => ruleCovers(a, b) || ruleCovers(b, a);

/**
 * A path rule's `/x` made absolute, so rules from different files compare: a user file's `/x` is `~/.claude/x`,
 * a project file's is the project's `x`. `at` ends with `/`.
 */
export const anchored = (rule: string, at: string) => rule.replace(/^((?:Read|Edit)\()\/(?!\/)/, `$1${at}`);
const anchorAll = (l: Lists, at: string): Lists => ({
  allow: l.allow.map((r) => anchored(r, at)),
  deny: l.deny.map((r) => anchored(r, at)),
  ask: l.ask.map((r) => anchored(r, at))
});
const USER_AT = '~/.claude/';
export const projectAt = (project: string) => `/${project}/`;
const PROJECT_ROOT = /^(?:Read|Edit)\(\/(?!\/)/;

export function lineOfRule(text: string, list: string, rule: string): number {
  return lineOfString(text, ['permissions', list], rule);
}

export function projectInsights(o: {
  kind: 'claude-project' | 'claude-local';
  text: string;
  layers: { managed: Lists | null; managedOnly: boolean; user: Lists; project: Lists; local: Lists };
  uses: ToolUseRecord[];
  proposals: Proposal[];
  history: { since: number | null; lastMatched: Record<string, number> };
  ctx: MatchCtx;
  now: number;
  /** The refiner's: the model that grouped `proposals` and its summary. Absent: prefix grouping. */
  grouping?: Insights['grouping'];
  summary?: string;
}): Insights {
  const base = { scope: 'project' as const, grouping: o.grouping ?? { by: 'prefix' as const } };
  if (o.layers.managedOnly) return { ...base, banner: MANAGED_ONLY, suggestions: [] };
  const { ctx, uses } = o;
  const own = listsOf(JSON.parse(o.text));
  const local = o.kind === 'claude-local';
  const layers = { managed: o.layers.managed, user: o.layers.user, project: local ? o.layers.project : own, local: local ? own : o.layers.local };
  const at = projectAt(ctx.project);
  const managed = anchorAll(layers.managed ?? EMPTY, at);
  const user = anchorAll(layers.user, USER_AT);
  const sessionsOf = (is: number[]) => new Set(is.map((i) => uses[i].sessionId)).size;
  const all = uses.map((_, i) => i);
  const ran = all.filter((i) => uses[i].outcome === 'ran');
  const worthy = ran.filter((i) => promptWorthy(uses[i], ctx));
  const approved = new Set(worthy.filter((i) => decide(uses[i], layers, ctx) === null));
  const rejected = uses.filter((u) => u.outcome === 'rejected');

  // Allow: approved uses, grouped; a rule wider than what was observed never survives.
  const merged = new Map<string, Proposal>();
  for (const p of o.proposals) {
    if (p.list !== 'allow') continue;
    const m = merged.get(p.rule);
    const risk = m?.risk && p.risk ? (RANK[m.risk] >= RANK[p.risk] ? m.risk : p.risk) : (m?.risk ?? p.risk);
    merged.set(p.rule, m ? { ...m, covers: [...m.covers, ...p.covers], risk } : p);
  }
  const allow: Suggestion[] = [];
  for (const { rule, covers: claimed, risk, what } of merged.values()) {
    if (neverSuggest(rule)) continue;
    if (rejected.some((u) => ruleMatches(rule, u, ctx))) continue;
    if (managed.deny.some((d) => overlaps(d, anchored(rule, at)))) continue;
    // Strict: a compound use counts only when this one rule takes every part.
    const covers = [...new Set(claimed)].filter((i) => approved.has(i) && ruleMatches(rule, uses[i], ctx));
    if (!covers.length) continue;
    const floor = riskFloor(rule, ctx);
    allow.push({
      key: `allow:allow:${rule}`, section: 'allow', action: 'add', list: 'allow', rule,
      uses: covers.length, sessions: sessionsOf(covers), promptsSaved: covers.length,
      risk: risk && RANK[risk] > RANK[floor] ? risk : floor, what: what ?? whatItAllows(rule), wide: rule.includes('*')
    });
  }
  allow.sort((a, b) => b.promptsSaved! - a.promptsSaved!);

  const share = (l: typeof layers) =>
    worthy.length ? Math.round((100 * worthy.filter((i) => decide(uses[i], l, ctx) === 'allow').length) / worthy.length) : 0;
  const ownPlus = { ...own, allow: [...own.allow, ...allow.map((s) => s.rule)] };
  const coverage = { rules: allow.length, pct: share({ ...layers, ...(local ? { local: ownPlus } : { project: ownPlus }) }), current: share(layers) };

  // Deny: rejected uses, grouped, then kept narrow. Blocks count loosely (`ruleReaches`), so they're never undercounted.
  // ponytail: a rejected compound command is skipped; which part was refused isn't known.
  const form = ruleForm(own);
  const anyDeny = [managed, user, anchorAll(layers.project, at), anchorAll(layers.local, at)].flatMap((l) => l.deny);
  const blocks = (rule: string) => ran.filter((i) => ruleReaches(rule, uses[i], ctx)).length;
  const deny = new Map<string, Suggestion>();
  const offer = (rule: string, covers: number[], reason?: string) => {
    if (deny.has(rule) || anyDeny.some((d) => ruleCovers(d, anchored(rule, at)))) return;
    deny.set(rule, {
      key: `deny:deny:${rule}`, section: 'deny', action: 'add', list: 'deny', rule,
      rejected: covers.length, sessions: sessionsOf(covers), blocksApproved: 0, ...(reason ? { reason } : {})
    });
  };
  const single = all.filter((i) => uses[i].outcome === 'rejected' && (!SHELL.has(uses[i].tool) || splitCompound(uses[i].command ?? '').length === 1));
  for (const g of prefixGroup(single.map((i) => uses[i]), form, ctx)) {
    const covers = g.covers.map((k) => single[k]);
    const n = blocks(g.rule);
    if (n === 0) {
      offer(g.rule, covers);
      continue;
    }
    const reason = `${g.rule} would also have blocked ${plural(n, 'approved use')}, so the exact command is offered.`;
    for (const [rule, is] of exactRules(covers.map((i) => [i, uses[i]]), ctx)) if (blocks(rule) === 0) offer(rule, is, reason);
  }
  const denies = [...deny.values()].sort((a, b) => b.rejected! - a.rejected!);

  // Clean-up of the file's own rules: the first label that applies.
  const cleanup: Suggestion[] = [];
  const push = (list: Suggestion['list'], rule: string, label: NonNullable<Suggestion['label']>, reason: string, more: Partial<Suggestion> = {}) => {
    const key = `cleanup:${list}:${rule}`;
    if (!cleanup.some((s) => s.key === key)) cleanup.push({ key, section: 'cleanup', action: 'remove', list, rule, label, reason, ...more });
  };
  const blockers = [layers.user, layers.project, layers.local].flatMap((l, k) => {
    const a = k === 0 ? USER_AT : at;
    return [...l.deny.map((r) => ({ r, a: anchored(r, a), deny: true })), ...l.ask.map((r) => ({ r, a: anchored(r, a), deny: false }))];
  });
  for (const list of LISTS) {
    const l = own[list];
    l.forEach((rule, i) => {
      if (l.filter((x) => x === rule).length > 1) return push(list, rule, 'Duplicate', `Listed twice in ${list}.`, { with: [rule] });
      // Of two rules that cover each other, only the later one goes.
      const by = l.find((x, j) => x !== rule && ruleCovers(x, rule) && !(j > i && ruleCovers(rule, x)));
      if (by) return push(list, rule, 'Duplicate', `Covered by ${by} in the same list.`);
      if (list !== 'allow') return;
      const ar = anchored(rule, at);
      const b = blockers.find((x) => overlaps(x.a, ar));
      if (b) {
        const whole = ruleCovers(b.a, ar);
        const reason = b.deny
          ? `Deny wins: ${b.r} blocks ${whole ? 'it, so this allow never applies' : 'part of it, so this allow applies only outside that'}.`
          : `${b.r} asks first for ${whole ? 'everything this allows, so it never applies' : 'part of what this allows'}.`;
        return push(list, rule, 'Contradiction', reason);
      }
      const md = managed.deny.find((d) => ruleCovers(d, ar));
      if (md) return push(list, rule, 'Overridden', `Your organisation denies ${layers.managed!.deny[managed.deny.indexOf(md)]}, so this allow never applies.`);
      const ua = layers.user.allow.find((_, k) => ruleCovers(user.allow[k], ar));
      if (ua) return push(list, rule, 'Covered by user settings', `${ua} in your user settings already covers it.`);
      const pa = local ? layers.project.allow.find((x) => ruleCovers(anchored(x, at), ar)) : undefined;
      if (pa) return push(list, rule, 'Covered by settings.json', `${pa} in this project's settings.json already covers it.`);
      if (rule.includes('*')) {
        const hits = ran.filter((k) => ruleMatches(rule, uses[k], ctx));
        const narrower = hits.length >= 2 ? prefixGroup(hits.map((k) => uses[k]), form, ctx).map((p) => p.rule) : [];
        if (narrower.length && narrower.every((r) => ruleCovers(rule, r) && !ruleCovers(r, rule))) {
          return push(list, rule, 'Wider than what ran', `Only uses that ${narrower.join(' and ')} cover ran here.`, { action: 'replace', with: narrower });
        }
      }
      const since = o.history.since;
      const last = o.history.lastMatched[rule];
      const recent = last !== undefined && o.now - last < UNUSED_DAYS * DAY;
      if (since !== null && !recent && !uses.some((u) => ruleReaches(rule, u, ctx))) {
        const days = Math.round((o.now - since) / DAY);
        push(list, rule, 'Unused', days < UNUSED_DAYS ? `No use in the last ${plural(days, 'day')} (history starts ${day(since)}).` : `No use in the last ${UNUSED_DAYS} days.`);
      }
    });
  }

  return {
    ...base,
    sessions: new Set(uses.map((u) => u.sessionId)).size,
    since: uses.reduce<number | null>((m, u) => (m === null || u.ts < m ? u.ts : m), null),
    coverage,
    ...(o.summary ? { summary: o.summary } : {}),
    suggestions: [...allow, ...denies, ...cleanup]
  };
}

/** Each distinct rejected command or path as an exact rule; other tools have nothing narrower. */
function exactRules(items: [number, ToolUseRecord][], ctx: MatchCtx): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [i, u] of items) {
    let rule: string | undefined;
    if (SHELL.has(u.tool) && u.command) rule = `${u.tool}(${u.command.trim()})`;
    else if (u.path) {
      const family = EDITS.has(u.tool) ? 'Edit' : 'Read';
      rule = u.path.startsWith(`${ctx.project}/`) ? `${family}(${u.path.slice(ctx.project.length)})` : `${family}(/${u.path})`;
    }
    if (rule) out.set(rule, [...(out.get(rule) ?? []), i]);
  }
  return out;
}

export function userInsights(o: {
  text: string;
  projectFiles: { path: string; project: string; text: string; hash: string }[];
  managed: Lists | null;
  managedOnly: boolean;
}): Insights {
  const base = { scope: 'user' as const, grouping: { by: 'prefix' as const } };
  if (o.managedOnly) return { ...base, banner: MANAGED_ONLY, suggestions: [] };
  const user = listsOf(JSON.parse(o.text));
  const U = anchorAll(user, USER_AT);
  const M = o.managed ?? EMPTY;
  // Only the permissions lists; a file that doesn't parse is skipped.
  const files = o.projectFiles.flatMap((f) => {
    try {
      const lists = listsOf(JSON.parse(f.text));
      return [{ f, lists, anchored: anchorAll(lists, projectAt(f.project)) }];
    } catch {
      return [];
    }
  });
  const target = (f: (typeof files)[number]['f'], list: string, rule: string) => ({ path: f.path, line: lineOfRule(f.text, list, rule), rule, hash: f.hash });
  const out: Suggestion[] = [];

  // Promote: a rule in 3 or more projects, `:*` and ` *` counting as the same.
  const norm = (r: string) => r.replace(/:\*\)$/, ' *)');
  for (const list of ['allow', 'deny'] as const) {
    const cand = new Map<string, { projects: Set<string>; forms: Map<string, number> }>();
    for (const { f, lists } of files) {
      for (const r of new Set(lists[list])) {
        if (PROJECT_ROOT.test(r)) continue; // a project's `/x` would mean `~/.claude/x` in the user file
        const c = cand.get(norm(r)) ?? { projects: new Set(), forms: new Map() };
        cand.set(norm(r), c);
        c.projects.add(f.project);
        c.forms.set(r, (c.forms.get(r) ?? 0) + 1);
      }
    }
    for (const [k, c] of cand) {
      if (c.projects.size < 3 || user[list].some((r) => norm(r) === k)) continue;
      const colon = (r: string) => Number(r.endsWith(':*)'));
      const rule = [...c.forms].sort((a, b) => b[1] - a[1] || colon(b[0]) - colon(a[0]))[0][0];
      if (list === 'allow' && (neverSuggest(rule) || M.deny.some((d) => overlaps(d, rule)))) continue;
      if (list === 'deny' && M.deny.some((d) => ruleCovers(d, rule))) continue;
      out.push({
        key: `promote:${list}:${rule}`, section: 'promote', action: 'add', list, rule, projects: [...c.projects],
        ...(list === 'allow' ? { risk: riskFloor(rule, { project: '', home: '' }), what: whatItAllows(rule) } : {})
      });
    }
  }

  // Covered: project rules a saved user rule already covers.
  for (const list of LISTS) {
    user[list].forEach((u, k) => {
      if (user[list].indexOf(u) !== k) return; // a duplicate is the project insights' business
      const targets = files.flatMap(({ f, lists, anchored: a }) =>
        [...new Set(lists[list])].filter((r) => ruleCovers(U[list][k], a[list][lists[list].indexOf(r)])).map((r) => target(f, list, r))
      );
      if (!targets.length) return;
      const projects = [...new Set(targets.map((t) => o.projectFiles.find((f) => f.path === t.path)!.project))];
      out.push({ key: `covered:${list}:${u}`, section: 'covered', action: 'remove-from-projects', list, rule: u, projects, targets });
    });
  }

  // Conflicts: a user allow against a project deny, or a deny in the user file. Deny wins.
  user.allow.forEach((u, k) => {
    if (user.allow.indexOf(u) !== k) return;
    const ua = U.allow[k];
    const targets = files.flatMap(({ f, lists, anchored: a }) =>
      [...new Set(lists.deny)].filter((d) => overlaps(ua, a.deny[lists.deny.indexOf(d)])).map((d) => target(f, 'deny', d))
    );
    const self = user.deny.find((_, j) => overlaps(ua, U.deny[j]));
    if (!targets.length && !self) return;
    out.push({
      key: `conflicts:allow:${u}`, section: 'conflicts', action: targets.length ? 'open' : 'none', list: 'allow', rule: u,
      reason: self ? `Deny wins: this file also denies ${self}.` : 'Deny wins',
      ...(targets.length ? { projects: [...new Set(targets.map((t) => o.projectFiles.find((f) => f.path === t.path)!.project))], targets } : {})
    });
  });

  // Overridden: a user allow a managed deny covers.
  user.allow.forEach((u, k) => {
    const d = M.deny.find((x) => ruleCovers(x, U.allow[k]));
    if (d && user.allow.indexOf(u) === k) out.push({ key: `overridden:allow:${u}`, section: 'overridden', action: 'remove', list: 'allow', rule: u, label: 'Overridden', reason: `Your organisation denies ${d}, so this allow never applies.` });
  });

  return { ...base, suggestions: out };
}
