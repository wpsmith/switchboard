import Anthropic from '@anthropic-ai/sdk';
import { createHash } from 'node:crypto';
import type { Risk } from '../../shared/claude-settings';
import { sameModel } from '../../shared/defaults';
import type { Settings } from '../../shared/types';
import { jsonObjects, type MessagesClient } from '../asks/classifier';
import { OLLAMA_URL } from '../models/ollama';
import { neverSuggest, prefixGroup, riskFloor, whatItAllows, type Proposal, type RuleForm } from './grouping';
import type { CachedRefinement, InsightsDb } from './insights-db';
import { anchored, projectAt } from './insights';
import { EDITS, READS, SHELL, promptWorthy, ruleCovers, ruleMatches, ruleReaches, type MatchCtx, type ToolUseRecord } from './rules';
import type { ScanResult } from './scan';

/**
 * The local model's grouping of permission insights (spec 5.10). Local only, always: the client is Ollama on this
 * Mac whatever ask detection uses. The model sees only distinct uses with counts, never a settings file, an `env`
 * block or an MCP config, and everything it says is checked before it's shown (Review Focus 5).
 */

export const INSIGHTS_MAX_USES = 300, INSIGHTS_TIMEOUT_MS = 60_000, MODEL_TEXT_MAX = 140;
/** How long getInsights waits for Ollama's first model list (ollamaSetup can take 4 s) before answering without a model. */
const LIST_WAIT_MS = 250;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const RISKS: Risk[] = ['low', 'medium', 'high'];

/** `SWITCHBOARD_INSIGHTS_OLLAMA_URL` only when it's on this Mac; in a test without one, a port nothing answers on. */
export function localOllamaUrl(env: NodeJS.ProcessEnv = process.env): string {
  const o = env.SWITCHBOARD_INSIGHTS_OLLAMA_URL;
  if (o) {
    try {
      if (LOOPBACK.has(new URL(o).hostname)) return o;
    } catch {
      // not a URL: ignored
    }
  }
  return env.SWITCHBOARD_DATA_DIR ? 'http://127.0.0.1:9' : OLLAMA_URL;
}

/** Ollama's Anthropic-compatible API; it needs no key, but the SDK wants one. No retries: `refine`'s timer is the limit. */
export function insightsClient(baseUrl: string = localOllamaUrl()): MessagesClient {
  return new Anthropic({ baseURL: baseUrl, apiKey: 'ollama', maxRetries: 0 }) as unknown as MessagesClient;
}

/** The setting; else the ask-detection model when it's local and Ollama has it; else qwen3 when Ollama has it. */
export function pickInsightsModel(s: Settings, available: string[]): string | null {
  const has = (m: string) => available.some((a) => sameModel(a, m));
  const set = s.claude?.insights?.model?.trim();
  if (set) return set;
  if (s.classifier.provider === 'ollama' && s.classifier.model && has(s.classifier.model)) return s.classifier.model;
  return has('qwen3') ? 'qwen3' : null; // small and fast; the local ask-detection model above is usually the suggested one
}

/** `value`: the command, the path (relative inside the project, `.` for the project itself, else absolute), the domain, or the argument. */
export interface DistinctUse {
  tool: string;
  value: string;
  count: number;
}

export function valueOf(u: ToolUseRecord, ctx: MatchCtx): string {
  if (u.path !== undefined) return u.path === ctx.project ? '.' : u.path.startsWith(`${ctx.project}/`) ? u.path.slice(ctx.project.length + 1) : u.path;
  return (u.command ?? u.domain ?? u.arg ?? '').trim();
}
const keyOf = (tool: string, value: string) => `${tool}\0${value}`;

/** The uses that ran and would have prompted, once each with a count: most frequent first, at most INSIGHTS_MAX_USES. */
export function distinctUses(uses: ToolUseRecord[], ctx: MatchCtx): DistinctUse[] {
  const m = new Map<string, DistinctUse>();
  for (const u of uses) {
    if (u.outcome !== 'ran' || !promptWorthy(u, ctx)) continue;
    const value = valueOf(u, ctx);
    const k = keyOf(u.tool, value);
    const d = m.get(k);
    if (d) d.count++;
    else m.set(k, { tool: u.tool, value, count: 1 });
  }
  return [...m.values()].sort((a, b) => b.count - a.count).slice(0, INSIGHTS_MAX_USES);
}

/** A distinct use as a use the matcher can take. */
function asUse(d: DistinctUse, ctx: MatchCtx): ToolUseRecord {
  const u: ToolUseRecord = { tool: d.tool, outcome: 'ran', sessionId: '', ts: 0 };
  if (SHELL.has(d.tool)) u.command = d.value;
  else if (EDITS.has(d.tool) || READS.has(d.tool)) u.path = d.value === '.' ? ctx.project : d.value.startsWith('/') ? d.value : `${ctx.project}/${d.value}`;
  else if (d.tool === 'WebFetch') u.domain = d.value;
  else if (d.value) u.arg = d.value;
  return u;
}

export interface RawProposal {
  rule: unknown;
  covers: unknown;
  risk: unknown;
  what: unknown;
}

const cut = (s: string) => s.slice(0, MODEL_TEXT_MAX);

const asRaw = (p: Record<string, unknown>): RawProposal => ({ rule: p.rule, covers: p.covers, risk: p.risk, what: p.what });

/**
 * The first JSON object in the reply with a `proposals` list, past any `<think>` block, prose or code fence. When
 * none parses (small models drop the closing brace, leave a raw tab in a string, or put a stray character after
 * one), each rule object that parses on its own is taken instead; every one is checked before use anyway.
 */
export function parseRefinement(text: string): { proposals: RawProposal[]; summary?: string } | null {
  const loose: RawProposal[] = [];
  for (const v of jsonObjects(text)) {
    const o = v as { proposals?: unknown; summary?: unknown; rule?: unknown };
    if (Array.isArray(o?.proposals)) {
      const proposals = o.proposals.filter((p): p is Record<string, unknown> => p !== null && typeof p === 'object').map(asRaw);
      return typeof o.summary === 'string' && o.summary.trim() ? { proposals, summary: cut(o.summary.trim()) } : { proposals };
    }
    if (o && typeof o === 'object' && typeof o.rule === 'string') loose.push(asRaw(o as Record<string, unknown>));
  }
  return loose.length ? { proposals: loose } : null;
}

/** The model's proposals that pass every check, `covers` still indexing `distinct`. */
function checkModel(raw: RawProposal[], o: { distinct: DistinctUse[]; uses: ToolUseRecord[]; managedDeny: string[]; rulePattern: RegExp | null; ctx: MatchCtx }): Proposal[] {
  const { ctx } = o;
  const at = projectAt(ctx.project);
  const rejected = o.uses.filter((u) => u.outcome === 'rejected');
  const deny = o.managedDeny.map((d) => anchored(d, at));
  const out: Proposal[] = [];
  for (const p of raw) {
    const rule = p.rule;
    if (typeof rule !== 'string' || (o.rulePattern && !o.rulePattern.test(rule)) || neverSuggest(rule)) continue;
    // Strict: a claim stands only when the rule takes that use (every part of a compound command).
    const claims = Array.isArray(p.covers) ? p.covers : [];
    const covers = [...new Set(claims)].filter(
      (i): i is number => Number.isInteger(i) && i >= 0 && i < o.distinct.length && ruleMatches(rule, asUse(o.distinct[i], ctx), ctx)
    );
    if (!covers.length) continue;
    // Loose: anything that could let a rejected use through, or touch a managed deny, goes.
    if (rejected.some((u) => ruleMatches(rule, u, ctx))) continue;
    // Overlap by the rules' text, and by any use the rule takes that a managed deny reaches (`src/**` against `//<project>/src/**`).
    const ar = anchored(rule, at);
    if (deny.some((d) => ruleCovers(d, ar) || ruleCovers(ar, d))) continue;
    if (o.managedDeny.length && o.uses.some((u) => ruleMatches(rule, u, ctx) && o.managedDeny.some((d) => ruleReaches(d, u, ctx)))) continue;
    const floor = riskFloor(rule, ctx);
    const risk = RISKS.includes(p.risk as Risk) && RISKS.indexOf(p.risk as Risk) > RISKS.indexOf(floor) ? (p.risk as Risk) : floor;
    out.push({ rule, list: 'allow', covers, risk, what: typeof p.what === 'string' && p.what.trim() ? cut(p.what.trim()) : whatItAllows(rule) });
  }
  return out;
}

/**
 * The model's proposals, checked, with `covers` mapped to indexes in `uses`. The uses no checked proposal takes
 * (including those past the first INSIGHTS_MAX_USES distinct ones) are prefix-grouped and appended.
 */
export function checkProposals(
  raw: RawProposal[],
  o: { distinct: DistinctUse[]; uses: ToolUseRecord[]; managedDeny: string[]; rulePattern: RegExp | null; ctx: MatchCtx; form?: RuleForm }
): Proposal[] {
  const byKey = new Map<string, number[]>();
  o.uses.forEach((u, j) => {
    if (u.outcome === 'rejected') return;
    const k = keyOf(u.tool, valueOf(u, o.ctx));
    const l = byKey.get(k);
    if (l) l.push(j);
    else byKey.set(k, [j]);
  });
  const taken = new Set<number>();
  const checked = checkModel(raw, o).map((p) => {
    const covers = p.covers.flatMap((i) => byKey.get(keyOf(o.distinct[i].tool, o.distinct[i].value)) ?? []);
    for (const j of covers) taken.add(j);
    return { ...p, covers };
  });
  const rest = o.uses.map((_, j) => j).filter((j) => !taken.has(j) && o.uses[j].outcome !== 'rejected');
  const grouped = prefixGroup(rest.map((j) => o.uses[j]), o.form ?? ':*', o.ctx).map((g) => ({ ...g, covers: g.covers.map((k) => rest[k]) }));
  return [...checked.filter((p) => p.covers.length), ...grouped];
}

const SYSTEM = `You group a developer's tool uses into Claude Code permission rules, so Claude stops asking before each one.
The user message is a JSON list of distinct uses, each {"tool","value","count"}; refer to them by their 0-based index in that list.
Reply with only one JSON object, no other text:
{"proposals":[{"rule":"...","covers":[indexes],"risk":"low|medium|high","what":"..."}],"summary":"..."}
Rule forms:
- Bash: "Bash(npm test:*)" allows any command starting with "npm test"; "Bash(git status)" allows exactly that command.
- Files: "Edit(src/**)" allows edits under the project's src folder (value is a relative path); "Edit(//abs/path/**)" for an absolute path (value starts with /). Use Edit for Edit, Write, MultiEdit and NotebookEdit; Read for Read, Glob, Grep and LS.
- WebFetch: "WebFetch(domain:example.com)". MCP tools: the tool's full name, such as "mcp__server__tool". Agent and Skill: "Agent(name)", "Skill(name)".
Keep every rule as narrow as the uses it covers. Group only uses that share a command and subcommand: for "npm test" and "npm run lint", "Bash(npm:*)" is too wide; give "Bash(npm test:*)" and "Bash(npm run lint:*)". Never a bare tool, "Bash(*)" or "Edit(**)".
"covers" lists only the indexes the rule really matches. "risk" is how much harm the rule could allow. "what" is one plain sentence under ${MODEL_TEXT_MAX} characters on what the rule lets Claude do. "summary" is one or two sentences under ${MODEL_TEXT_MAX} characters on these uses.`;

/**
 * The local model, with thinking off and temperature 0, under one 60 s timer. A reply that doesn't parse is asked for
 * once more, sampled, within that timer. Rejects on a timeout, a failed call, or two replies with no proposals.
 */
export async function refine(o: { client: MessagesClient; model: string; distinct: DistinctUse[]; signal?: AbortSignal }): Promise<{ proposals: RawProposal[]; summary?: string }> {
  o.signal?.throwIfAborted();
  const ac = new AbortController();
  // Our own race as well as the signal: a client that ignores the signal still stops waiting.
  const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener('abort', () => reject(ac.signal.reason)));
  const timer = setTimeout(() => ac.abort(new Error(`insights request timed out after ${INSIGHTS_TIMEOUT_MS} ms`)), INSIGHTS_TIMEOUT_MS);
  const stop = () => ac.abort(o.signal?.reason);
  o.signal?.addEventListener('abort', stop);
  try {
    // Temperature 0 gives the same reply each time (checked on the container); Ollama's Anthropic endpoint takes no
    // seed. So the one retry samples (0.7): asking again at 0 would get the same unparsable reply.
    const params = (temperature: number) => ({
      model: o.model,
      max_tokens: 4096,
      temperature,
      thinking: { type: 'disabled' },
      system: SYSTEM,
      messages: [{ role: 'user', content: JSON.stringify(o.distinct) }]
    });
    for (const t of [0, 0.7]) {
      const res = await Promise.race([o.client.messages.create(params(t), { signal: ac.signal }), aborted]);
      const text = (res?.content ?? []).filter((b: { type?: string }) => b?.type === 'text').map((b: { text: string }) => b.text).join('');
      const parsed = parseRefinement(text);
      if (parsed) return parsed;
    }
    throw new Error('the model gave no proposals');
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', stop);
  }
}

/** The model plus every transcript file's path, size and modification time: more lines, or a new file, make it stale. */
export function cacheKey(model: string, files: { path: string; size: number; mtimeMs: number }[]): string {
  const list = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => [f.path, f.size, f.mtimeMs]);
  return createHash('sha256').update(JSON.stringify([model, list])).digest('hex');
}

type Checks = { managedDeny: string[]; rulePattern: RegExp | null; ctx: MatchCtx; form?: RuleForm };

/** Per-project model refinement in the background, cached in insights.db, and always re-checked before use. */
export class InsightsRefiner {
  private running = new Map<string, Promise<void>>();
  /** The last failed key per project, so a dead or slow Ollama isn't asked again on every keystroke. */
  private failed = new Map<string, { key: string; at: number }>();
  /** Projects told "no model" while the first model list was still coming: each gets a `refined` event when it does. */
  private waiting = new Set<string>();
  /** Ollama's model list, asked for at most once a minute and refreshed behind the last answer, so a slow Ollama costs one wait, not one per recompute. */
  private models: { list: string[] | null; at: number; asking: Promise<string[]> | null } = { list: null, at: 0, asking: null };

  constructor(
    private readonly o: {
      db: InsightsDb;
      client: () => MessagesClient;
      available: () => Promise<string[]>;
      settings: () => Settings;
      onRefined: (project: string) => void;
    }
  ) {}

  /** Cached and fresh: the checked proposals. Stale or missing: starts one background refine for the project (never two at once) and returns null. */
  async proposals(project: string, scan: ScanResult, c: Checks): Promise<{ model: string | null; refining: boolean; proposals: Proposal[] | null; summary?: string }> {
    // A model named in the settings needs no list; otherwise a list that's slow to come never holds the panel.
    const s = this.o.settings();
    const model = pickInsightsModel(s, []) ?? pickInsightsModel(s, (await this.available(project)) ?? []);
    if (!model) return { model: null, refining: false, proposals: null };
    const key = cacheKey(model, scan.files);
    const distinct = distinctUses(scan.uses, c.ctx);
    const hit = this.o.db.cached(project);
    if (hit?.key === key) {
      // Never trusted: each cached rule claims every use and keeps only what it matches today.
      const all = distinct.map((_, i) => i);
      const rules: unknown[] = Array.isArray(hit.value?.rules) ? hit.value.rules : [];
      const raw = rules.map((r) => {
        const o = (r ?? {}) as Partial<RawProposal>;
        return { rule: o.rule, covers: all, risk: o.risk, what: o.what };
      });
      const proposals = checkProposals(raw, { ...c, distinct, uses: scan.uses });
      const s = hit.value?.summary;
      return { model, refining: this.running.has(project), proposals, ...(typeof s === 'string' && s.trim() ? { summary: cut(s.trim()) } : {}) };
    }
    const f = this.failed.get(project);
    if (f?.key === key && Date.now() - f.at < INSIGHTS_TIMEOUT_MS) return { model, refining: false, proposals: null };
    if (!this.running.has(project)) {
      // Never rejects: nothing awaits it, so a throwing onRefined mustn't become an unhandled rejection.
      const job = this.run(project, key, model, distinct, scan, c).catch(() => {}).finally(() => this.running.delete(project));
      this.running.set(project, job);
    }
    return { model, refining: true, proposals: null };
  }

  /**
   * The last list, or the first one if it comes within LIST_WAIT_MS. Later than that: null now, and one `refined`
   * event per waiting project when it comes, so the panel shows the deterministic results at once.
   */
  private async available(project: string): Promise<string[] | null> {
    const m = this.models;
    if (!m.asking && Date.now() - m.at >= INSIGHTS_TIMEOUT_MS) {
      m.asking = this.o.available().catch(() => [] as string[]).then((list) => {
        Object.assign(m, { list, at: Date.now(), asking: null });
        return list;
      });
    }
    if (m.list) return m.list;
    const asking = m.asking!;
    let timer: NodeJS.Timeout | undefined;
    const quick = await Promise.race([asking, new Promise<null>((r) => (timer = setTimeout(r, LIST_WAIT_MS, null)))]);
    clearTimeout(timer);
    if (quick === null && !this.waiting.has(project)) {
      this.waiting.add(project);
      void asking.then((list) => {
        this.waiting.delete(project);
        if (pickInsightsModel(this.o.settings(), list)) this.o.onRefined(project);
      }).catch(() => {}); // a throwing onRefined mustn't become an unhandled rejection
    }
    return quick;
  }

  private async run(project: string, key: string, model: string, distinct: DistinctUse[], scan: ScanResult, c: Checks): Promise<void> {
    try {
      const r = distinct.length ? await refine({ client: this.o.client(), model, distinct }) : { proposals: [] };
      const checked = checkModel(r.proposals, { ...c, distinct, uses: scan.uses });
      // Rules, risks and the model's text only: never a command, a path or transcript text.
      const value: CachedRefinement = {
        model,
        rules: checked.map((p) => ({ rule: p.rule, list: p.list, risk: p.risk!, what: p.what! })),
        ...(r.summary ? { summary: r.summary } : {})
      };
      this.o.db.setCached(project, key, value);
      this.failed.delete(project);
    } catch {
      this.failed.set(project, { key, at: Date.now() }); // the deterministic results stay
      return;
    }
    this.o.onRefined(project);
  }
}
