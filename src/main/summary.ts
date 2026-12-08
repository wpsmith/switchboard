// Summarize a thread (main spec, "Summarize"): the transcript's messages and tool names, newest kept, go to the model in
// force for ask detection and nowhere else. The last summary per session is kept in memory only; nothing of the
// transcript or the summary is logged.
import type { Settings, ThreadItem } from '../shared/types';
import { MODEL_SETTINGS, summaryBlocked, type SummaryResult } from '../shared/summary';
import { modelUnavailable, Timeout } from './asks/classifier';
import { signInNeeded } from './aws/cli';

export const SUMMARY_SYSTEM =
  "You summarize a coding agent's session for the person running it. Reply in short plain English, as markdown, under these four bold headings in this order: **Doing**, **Done**, **Blocked or waiting on you**, **Next steps**. Give each one to three short bullets, or \"Nothing\". Say only what the transcript shows; don't invent work.";

/**
 * Characters of transcript each provider is sent, about a quarter as many tokens. ponytail: a fixed guess per provider,
 * sized for Ollama's default context window (4096 tokens, with room for the reply) and Haiku's 200k; read the model's
 * own window (Ollama's /api/show) if summaries come back cut short.
 */
const BUDGET: Record<string, number> = { ollama: 10_000, gateway: 40_000, bedrock: 120_000 };
/** One message's most: a long paste mustn't crowd out the rest. */
const MESSAGE_MAX = 2_000;
/** Messages read from the store, newest first: far more than any budget holds. */
export const ITEMS_MAX = 2_000;
const MAX_TOKENS = 700;
/** A cold local model takes a while to load (20 s for qwen3.6 q4) before it writes ~700 tokens. */
const TIMEOUT_MS: Record<string, number> = { ollama: 120_000 };
const DEFAULT_TIMEOUT_MS = 60_000;

const WHO: Partial<Record<ThreadItem['kind'], string>> = { user: 'User', agent: 'Agent', tools: 'Tools' };
const isMessage = (i: ThreadItem): boolean => i.kind === 'user' || i.kind === 'agent';
const clip = (t: string): string => (t.length > MESSAGE_MAX ? `${t.slice(0, MESSAGE_MAX)} …[cut]` : t);

/**
 * The prompt for `items` (oldest first): user and agent messages and the tool-name lines, newest first until `budget`
 * characters are used. `total` is every message the session has (some may not be in `items`); the rest are omitted.
 */
export function summaryPrompt(items: ThreadItem[], total: number, budget: number): { prompt: string; count: number; omitted: number; lastTs: number } {
  const lines: string[] = [];
  let used = 0, count = 0, lastTs = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!, who = WHO[it.kind];
    if (!who || !it.text.trim()) continue;
    const line = `${who}: ${clip(it.text.trim())}`;
    if (used + line.length > budget && lines.length) break;
    lines.push(line);
    used += line.length + 2;
    if (isMessage(it)) {
      count++;
      lastTs ||= it.ts;
    }
  }
  const omitted = Math.max(0, total - count);
  const note = omitted ? `The ${omitted} older message${omitted === 1 ? ' is' : 's are'} left out.\n\n` : '';
  return { prompt: `${note}The transcript, oldest first:\n\n${lines.reverse().join('\n\n')}`, count, omitted, lastTs };
}

/** One line the panel shows for a failed call. Never the prompt: a gateway may echo it back in its error. */
export function summaryError(e: unknown, c: Settings['classifier'], model: string | undefined): string {
  const msg = String((e as Error)?.message ?? e);
  if (e instanceof Timeout) return `${msg}: try Refresh, or a faster model in ${MODEL_SETTINGS}`;
  if (modelUnavailable(e)) {
    const name = model || (c.provider === 'ollama' ? c.model : c.provider === 'gateway' ? c.gatewayModel : undefined);
    return `The model ${name ? `${name} ` : ''}isn't available: ${MODEL_SETTINGS}`;
  }
  const unreachable = (e as Error)?.name === 'APIConnectionError' || /ECONNREFUSED|fetch failed|Connection error/i.test(msg);
  if (unreachable && c.provider === 'ollama') return "Ollama isn't running";
  if (unreachable && c.provider === 'gateway') return `The gateway can't be reached: ${MODEL_SETTINGS}`;
  if (c.provider === 'bedrock' && signInNeeded(msg)) return `The AWS sign-in has expired: ${MODEL_SETTINGS}`;
  const first = msg.split('\n')[0]!.trim();
  return first.length > 160 ? `${first.slice(0, 157)}…` : first || 'The summary failed';
}

export interface SummaryDeps {
  /** The session's newest ITEMS_MAX items, oldest first, and how many user and agent messages it has in all. */
  thread(sessionId: string): { items: ThreadItem[]; total: number };
  /** The provider in force for ask detection. */
  cfg(): Settings['classifier'];
  /** summary.model: empty is the provider's own. */
  model(): string | undefined;
  generate(system: string, prompt: string, o: { maxTokens: number; timeoutMs: number; model?: string }): Promise<string>;
  now(): number;
}

export class Summaries {
  private last = new Map<string, Extract<SummaryResult, { ok: true }>>();
  private running = new Map<string, Promise<SummaryResult>>();

  constructor(private readonly deps: SummaryDeps) {}

  /** The last summary unless `refresh`; else a new one. A call while one runs for the session gets that one. */
  summarize(sessionId: string, refresh = false): Promise<SummaryResult> {
    const had = this.last.get(sessionId);
    if (had && !refresh) return Promise.resolve(had);
    let p = this.running.get(sessionId);
    if (!p) {
      p = this.run(sessionId).finally(() => this.running.delete(sessionId));
      this.running.set(sessionId, p);
    }
    return p;
  }

  private async run(sessionId: string): Promise<SummaryResult> {
    const c = this.deps.cfg(), model = this.deps.model() || undefined;
    const blocked = summaryBlocked(c, undefined, model);
    if (blocked) return { ok: false, reason: blocked };
    const { items, total } = this.deps.thread(sessionId);
    const p = summaryPrompt(items, total, BUDGET[c.provider!] ?? BUDGET.ollama!);
    if (!p.count) return { ok: false, reason: 'There are no messages to summarize yet' };
    try {
      const text = await this.deps.generate(SUMMARY_SYSTEM, p.prompt, { maxTokens: MAX_TOKENS, timeoutMs: TIMEOUT_MS[c.provider!] ?? DEFAULT_TIMEOUT_MS, model });
      const r = { ok: true as const, text, at: this.deps.now(), count: p.count, omitted: p.omitted, lastTs: p.lastTs };
      this.last.set(sessionId, r);
      return r;
    } catch (e) {
      return { ok: false, reason: summaryError(e, c, model) };
    }
  }
}
