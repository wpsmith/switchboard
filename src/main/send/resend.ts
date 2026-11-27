// Held messages that are resent on their own (send.autoResend): only holds where nothing was typed and the
// reason can pass (a menu up, the input box not showing yet). Core calls ready() when a session's screen shows
// Claude's empty input box; each resend is a normal send, with all of its checks.
import { randomUUID } from 'node:crypto';
import type { Resend, SendResult } from '../../shared/types';

const BACKOFF_MS = 5_000; // after a held resend, the next waits 5 s, then 10, 20 ...

/** Held before anything was typed, for a reason that can pass. A partly typed send is held 'error', so never retried. */
export const retryable = (r: SendResult): boolean => !r.ok && (r.held === 'menu-showing' || r.held === 'not-ready');

export const waitingText = (p: Resend): string => `Not sent yet — will resend when Claude's input box is back (${p.tries + 1} of ${p.of})`;

export class Resends {
  private list: (Resend & { notBefore: number })[] = [];
  private typing = new Map<string, string>(); // session id -> the id being typed

  constructor(
    private readonly deps: {
      /** Types it, with a normal send's checks; null when it's no longer wanted (its ask was answered another way). */
      attempt(p: Resend): Promise<SendResult | null>;
      gaveUp(p: Resend): void;
      changed(): void;
      now(): number;
    }
  ) {}

  /** Oldest first, for the Snapshot. */
  all(): Resend[] {
    return this.list.map(({ notBefore: _, ...p }) => ({ ...p }));
  }

  /** True while one of the session's messages (other than a reply to `askId`) waits, so a new one goes behind it. */
  waiting(sessionId: string, askId?: string): boolean {
    return this.list.some((p) => p.sessionId === sessionId && p.state === 'waiting' && !(askId && p.askId === askId));
  }

  /**
   * After a send: a retryable hold waits for `of` resends (none: given up at once) and comes back with its id; anything
   * else is given back as it is. A reply to an ask supersedes that ask's earlier reply.
   */
  hold(sessionId: string, text: string, askId: string | undefined, r: SendResult, of: number, status = false): SendResult {
    if (r.ok || !retryable(r)) return r;
    if (askId) this.list = this.list.filter((p) => !(p.sessionId === sessionId && p.askId === askId && this.typing.get(sessionId) !== p.id));
    const p = { id: randomUUID(), sessionId, text, ...(askId && { askId }), ...(status && { status: true as const }), tries: 0, of, state: 'waiting' as const, detail: r.detail, notBefore: 0 };
    this.list.push(p);
    if (of <= 0) this.giveUp(p);
    this.deps.changed();
    return { ...r, detail: p.state === 'waiting' ? waitingText(p) : r.detail, resend: p.id };
  }

  /** The session's screen shows Claude's input box: resends its oldest waiting message, if its backoff is over. */
  async ready(sessionId: string): Promise<void> {
    if (this.typing.has(sessionId)) return;
    const p = this.list.find((x) => x.sessionId === sessionId && x.state === 'waiting');
    if (!p || p.notBefore > this.deps.now()) return;
    this.typing.set(sessionId, p.id);
    let r: SendResult | null;
    try {
      r = await this.deps.attempt(p);
    } catch (e) {
      r = { ok: false, held: 'error', detail: e instanceof Error ? e.message : String(e) };
    } finally {
      this.typing.delete(sessionId);
    }
    if (!this.list.includes(p)) return; // dropped meanwhile: the session ended, was muted or removed
    if (r === null || r.ok) this.list = this.list.filter((x) => x !== p);
    else {
      p.tries++;
      p.detail = r.detail;
      p.notBefore = this.deps.now() + BACKOFF_MS * 2 ** (p.tries - 1);
      if (!retryable(r) || p.tries >= p.of) this.giveUp(p);
    }
    this.deps.changed();
  }

  /** Edit, delete or Send again: takes it off the list. Null if it's gone, or being typed (it may be in the box already). */
  cancel(id: string): Resend | null {
    const p = this.list.find((x) => x.id === id);
    if (!p || this.typing.get(p.sessionId) === id) return null;
    this.list = this.list.filter((x) => x !== p);
    this.deps.changed();
    const { notBefore: _, ...out } = p;
    return out;
  }

  /** The session was muted, removed or ended: none of its messages go. */
  dropSession(sessionId: string): void {
    const before = this.list.length;
    this.list = this.list.filter((p) => p.sessionId !== sessionId);
    if (this.list.length !== before) this.deps.changed();
  }

  private giveUp(p: Resend & { notBefore: number }): void {
    p.state = 'gave-up';
    this.deps.gaveUp({ ...p });
  }
}
