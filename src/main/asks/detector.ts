import type { Ask, ClassifyFn, MachineId, SessionStatus, ThreadItem } from '../../shared/types';
import { askUserQuestions, summarizeTools, type TranscriptEntry } from '../transcript/parse';
import { detectByRules, keepAsked } from './rules';
import { promptOptions, promptText, unnumbered, type ScreenState } from '../send/screen';

export type DetectorEvent =
  // rulesOnly: never ask the model (the first-launch import, which would otherwise make thousands of calls)
  | { type: 'entry'; sessionId: string; machine: MachineId; entry: TranscriptEntry; item: ThreadItem | null; rulesOnly?: boolean }
  | { type: 'status'; sessionId: string; status: SessionStatus; at: number } // from Stop hook or agents --json
  | { type: 'screen'; sessionId: string; machine: MachineId; state: ScreenState; text: string; at: number }
  // A Notification hook whose screen couldn't be read (the hook's message is all there is)
  | { type: 'notification'; sessionId: string; machine: MachineId; message: string; at: number };

export const FAILURE_QUESTION = 'The turn stopped with an error.';

const SCREEN_QUESTION = {
  permission: 'Do you want to proceed?',
  trust: 'Is this a project you created or one you trust?'
} as const;

/**
 * Turns transcript entries, session status changes and screen reads into asks (spec 6.4).
 * Blocked vs. went ahead: a text ask without a blocked cue starts as went-ahead and
 * flips to blocked if the session goes idle before any further agent, tool or user entry.
 */
export class AskDetector {
  /** Last went-ahead text ask per session, while nothing has come after it. */
  private pending = new Map<string, Ask>();
  /** Last permission/trust screen per session, so a repeated read adds no second ask. */
  private screens = new Map<string, string>();
  private machines = new Map<string, MachineId>();
  /** Tool names of each session's assistant entries since its last assistant text or typed user entry. */
  private tools = new Map<string, string[]>();
  /** Each session's last API error, while nothing has come after it; raised as a failure ask on idle. */
  private failures = new Map<string, { itemId: string; text: string; ts: number; tools: string[] }>();

  constructor(private deps: { classify: ClassifyFn | null; minModelChars: number; idGen: () => string }) {}

  async handle(ev: DetectorEvent): Promise<Ask[]> {
    if (ev.type === 'status') return this.onStatus(ev.sessionId, ev.status);
    this.machines.set(ev.sessionId, ev.machine);
    if (ev.type === 'screen') return this.onScreen(ev);
    if (ev.type === 'notification') return this.onHook(ev);
    return this.onEntry(ev.sessionId, ev.machine, ev.entry, ev.item, ev.rulesOnly);
  }

  /** The shortest agent message the model is asked about, or null when there's no model. */
  get modelMinChars(): number | null {
    return this.deps.classify ? this.deps.minModelChars : null;
  }

  /** The model's verdict on an agent message; null with no model, under minModelChars, or a failed call or junk reply. */
  private async verdict(text: string): Promise<Awaited<ReturnType<ClassifyFn>>> {
    const { classify, minModelChars } = this.deps;
    if (!classify || text.length < minModelChars) return null;
    try {
      return await classify(text);
    } catch {
      return null; // the rules' answer stands
    }
  }

  /** Asks the model about an agent message the rules didn't flag (the import's re-check): an ask on a yes. */
  async modelYes(sessionId: string, item: ThreadItem): Promise<Ask | null> {
    const res = item.kind === 'agent' ? await this.verdict(item.text) : null;
    if (!res?.isAsk) return null;
    return this.make(sessionId, this.machines.get(sessionId) ?? 'local', {
      kind: 'text',
      itemId: item.id,
      question: item.text,
      context: '',
      options: keepAsked(res.options, item.text),
      blocked: res.blocked,
      since: item.ts
    });
  }

  private async onEntry(
    sessionId: string,
    machine: MachineId,
    entry: TranscriptEntry,
    item: ThreadItem | null,
    rulesOnly = false
  ): Promise<Ask[]> {
    // Anything the agent (or the user) does after a went-ahead ask means it didn't stop on it.
    if (entry.type === 'assistant' || entry.type === 'user') {
      this.pending.delete(sessionId);
      this.failures.delete(sessionId);
    }
    this.forgetHook(sessionId); // it carried on, so the prompt the hook told of is gone
    if (entry.isSidechain) return [];
    if (entry.type === 'user' && !entry.isToolResult && !entry.isSystemOrigin) this.tools.delete(sessionId);
    if (entry.type !== 'assistant') return [];

    const itemId = item?.id ?? entry.uuid;
    const tools = entry.text && !entry.isApiError ? [] : (this.tools.get(sessionId) ?? []);
    this.tools.set(sessionId, [...tools, ...entry.toolUses.map((t) => t.name)]);
    if (entry.isApiError) {
      this.failures.set(sessionId, { itemId, text: entry.text, ts: entry.ts, tools });
      return [];
    }
    const asks = askUserQuestions(entry).map((q) =>
      this.make(sessionId, machine, {
        kind: 'question-prompt',
        itemId,
        question: q.question,
        context: '',
        options: q.options,
        blocked: true,
        since: entry.ts
      })
    );

    if (entry.text) {
      const r = detectByRules(entry.text);
      // The model has the final say when it answers, a rule's false flag included; else the rules' answer stands.
      // A `! command` for the user to run isn't a guess, so it isn't put to the model.
      const v = rulesOnly || r.runThis ? null : await this.verdict(entry.text);
      const ask = (v ?? r).isAsk
        ? this.make(sessionId, machine, {
            kind: 'text',
            itemId,
            ...splitQuestion(entry.text, r.question),
            // a model's options must be in the question or the list under it, not a list elsewhere in the message
            options: v ? keepAsked(v.options, entry.text) : r.options,
            blocked: v ? v.blocked : r.blockedCue,
            since: entry.ts
          })
        : null;
      if (ask) {
        asks.push(ask);
        // Tool calls in the same message mean it already carried on.
        if (!ask.blocked && entry.toolUses.length === 0) this.pending.set(sessionId, ask);
      }
    }
    return asks;
  }

  private onStatus(sessionId: string, status: SessionStatus): Ask[] {
    this.forgetHook(sessionId);
    if (status === 'busy') return [];
    const ask = this.pending.get(sessionId);
    this.pending.delete(sessionId);
    if (status === 'ended') this.screens.delete(sessionId);
    if (status !== 'idle') return [];
    const asks = ask ? [{ ...ask, blocked: true }] : [];
    const f = this.failures.get(sessionId);
    this.failures.delete(sessionId);
    if (f) {
      const context = f.text + (f.tools.length ? '\n\nLast step: ' + summarizeTools(f.tools) : '');
      const machine = this.machines.get(sessionId) ?? 'local';
      asks.push(this.make(sessionId, machine, { kind: 'failure', itemId: f.itemId, question: FAILURE_QUESTION, context, options: [], blocked: true, since: f.ts }));
    }
    return asks;
  }

  private onScreen(ev: Extract<DetectorEvent, { type: 'screen' }>): Ask[] {
    // A held message waits on the user like a permission prompt; a question prompt's ask comes from the transcript.
    const kind = ev.state === 'menu' && unnumbered(ev.state, ev.text) ? 'permission' : ev.state;
    if (kind !== 'permission' && kind !== 'trust') {
      this.screens.delete(ev.sessionId);
      return [];
    }
    // Keyed on the prompt, not the whole screen: output above it (a subagent's timer, a spinner) changes every read.
    const p = promptText(ev.text), options = promptOptions(ev.text);
    const key = JSON.stringify([kind, p, options]);
    if (this.screens.get(ev.sessionId) === key) return [];
    this.screens.set(ev.sessionId, key);
    return [
      this.make(ev.sessionId, ev.machine, {
        kind,
        itemId: null,
        question: kind === 'trust' ? SCREEN_QUESTION.trust : p.question || SCREEN_QUESTION.permission,
        context: p.context,
        options,
        blocked: true,
        since: ev.at
      })
    ];
  }

  /** A Notification hook about permission, for a session whose screen can't be read; once per prompt. Core closes it when the session works again. */
  private onHook(ev: Extract<DetectorEvent, { type: 'notification' }>): Ask[] {
    const key = `hook\n${ev.message}`;
    if (!/permission/i.test(ev.message) || this.screens.has(ev.sessionId)) return [];
    this.screens.set(ev.sessionId, key);
    return [
      this.make(ev.sessionId, ev.machine, { kind: 'permission', itemId: null, question: ev.message, context: '', options: [], blocked: true, since: ev.at })
    ];
  }

  private forgetHook(sessionId: string): void {
    if (this.screens.get(sessionId)?.startsWith('hook\n')) this.screens.delete(sessionId);
  }

  private make(
    sessionId: string,
    machine: MachineId,
    a: Pick<Ask, 'kind' | 'itemId' | 'question' | 'context' | 'options' | 'blocked' | 'since'>
  ): Ask {
    return { id: this.deps.idGen(), sessionId, machine, ...a, state: 'open', answerItemId: null, closedAt: null };
  }
}

/**
 * A text ask's question sentence, and the rest of the message as its context (as the prototype shows them). The
 * context keeps its line breaks: it's Markdown, and its lists and paragraphs are shown as such.
 */
export function splitQuestion(text: string, question = detectByRules(text).question): { question: string; context: string } {
  const i = question ? text.indexOf(question) : -1;
  if (!question) return { question: text, context: '' };
  if (i < 0) return { question, context: text.trim() };
  const before = text.slice(0, i).trimEnd(), after = text.slice(i + question.length).trimStart();
  const gap = text.slice(before.length, i) + text.slice(i + question.length, text.length - after.length);
  const join = /\n\s*\n/.test(gap) ? '\n\n' : gap.includes('\n') ? '\n' : ' ';
  return { question, context: (before && after ? before + join + after : before + after).trim() };
}
