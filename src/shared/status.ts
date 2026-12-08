import type { Session, Machine, Ask, HeldReason, Resend } from './types';

export const DEFAULT_STATUS_PROMPT = 'Quick status update: what have you done, what are you doing now, and is anything blocking you?';

export interface StatusUpdateRef {
  itemId: string;
  ts: number;
  text: string;
  asked?: { itemId: string; ts: number; text: string };
}

export interface StatusFacts {
  pending?: { ts: number };
  last?: StatusUpdateRef;
  since: number;
  gap?: { reason: string; at: number };
  idleAt?: number;
  busyAfter?: number;
}

export type StatusChoice =
  | { kind: 'ask' }
  | { kind: 'pending'; askedAt: number; queued?: Queued }
  | { kind: 'recent'; update: StatusUpdateRef; since: number }
  | { kind: 'unchanged'; update: StatusUpdateRef };

/** A status prompt held in auto-resend's queue: the queue's own count (send/resend.ts waitingText). */
export type Queued = Pick<Resend, 'tries' | 'of'>;

/** The session's status prompt waiting in Snapshot.resends to be resent, if one is. */
export const queuedAsk = (resends: Resend[] | undefined, sessionId: string): Resend | undefined =>
  resends?.find((p) => p.sessionId === sessionId && p.status && p.state === 'waiting');

/** A queued status prompt, in the card and the icon's tooltip. */
export const waitingToAsk = (q: Queued): string => `Waiting to ask — Claude's input box isn't showing (resend ${q.tries + 1} of ${q.of})`;

export type AskStatusResult =
  | { asked: true; receipt: string; reply?: StatusUpdateRef | null }
  | { asked: false; shown: 'pending' | 'recent' | 'unchanged'; reason: string; more: string; update?: StatusUpdateRef; askedAt?: number }
  | { asked: false; held: HeldReason | 'blocked'; detail: string };

export const promptToSend = (setting: string | undefined): string => {
  const trimmed = setting?.trim() || '';
  return trimmed === '' ? DEFAULT_STATUS_PROMPT : trimmed;
};

const HHMM = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); // one, not one per call
export const hhmm = (ts: number): string => HHMM.format(ts);

/** The tooltip's short form (spec 5.1): "1 min ago". */
const agoShort = (m: number): string => (m < 1 ? 'just now' : Math.floor(m) + ' min ago');

const mins = (m: number): string => {
  if (m < 1) return 'less than a minute';
  if (m < 2) return '1 minute';
  if (m < 60) return Math.floor(m) + ' minutes';
  return Math.floor(m / 60) + 'h ' + Math.floor(m % 60) + 'm';
};

const oldShort = (m: number): string => {
  if (m < 1) return 'just now';
  return Math.floor(m) + ' min old';
};

/** An ask that shows a menu in the pane (permission, trust, question prompt): free text is never typed into one. */
export const menuAsk = (a: Ask): boolean => a.kind === 'permission' || a.kind === 'trust' || a.kind === 'question-prompt';

export function blockedWhy(s: Session, m: Machine | undefined, asks: Ask[]): string | null {
  if (s.status === 'ended') {
    return 'The session has ended. Resume it to ask for status.';
  }

  if (!m || m.state !== 'connected') {
    const label = m?.label || s.machine;
    if (!m || m.state === 'signed-out') {
      return `${label} is signed out. Sign in to AWS to reach this agent.`;
    }
    if (m.state === 'unreachable') {
      return `${label} is unreachable.`;
    }
    if (m.state === 'connecting') {
      return `${label} is connecting.`;
    }
  }

  if (s.target.kind === 'none') {
    return "It isn't in tmux or herdr, so Switchboard can read it but can't type into it.";
  }

  const blockingAsk = asks.find(a => a.sessionId === s.id && a.state === 'open' && menuAsk(a));
  if (blockingAsk) {
    const promptType = blockingAsk.kind === 'permission' ? 'permission' : blockingAsk.kind === 'trust' ? 'trust' : 'question';
    return `It's showing a ${promptType} prompt. Answer that first: free text is never typed into a menu.`;
  }

  return null;
}

/** `queued`: the session's status prompt waiting in the held-send queue, which is pending however the facts read. */
export function statusChoice(f: StatusFacts | undefined, s: Session, m: Machine | undefined, now: number, reuseWithinMin: number, queued?: Queued): StatusChoice {
  if (f?.pending || queued) {
    return { kind: 'pending', askedAt: f?.pending?.ts ?? now, ...(queued && { queued: { tries: queued.tries, of: queued.of } }) };
  }

  if (!f) {
    return { kind: 'ask' };
  }

  if (!f.last) {
    return { kind: 'ask' };
  }

  const ageMin = (now - f.last.ts) / 60_000;

  if (reuseWithinMin > 0 && ageMin < reuseWithinMin) {
    return { kind: 'recent', update: f.last, since: f.since };
  }

  if (!f.gap && f.since === 0 && f.idleAt !== undefined && f.busyAfter === undefined && s.status === 'idle' && m?.state === 'connected') {
    return { kind: 'unchanged', update: f.last };
  }

  return { kind: 'ask' };
}

export function askTip(s: Session, m: Machine | undefined, asks: Ask[], f: StatusFacts | undefined, now: number, reuseWithinMin: number, queued?: Queued): [string, string] {
  const why = blockedWhy(s, m, asks);
  if (why) {
    return [`Can't ask ${s.name} for status`, why];
  }

  const c = statusChoice(f, s, m, now, reuseWithinMin, queued);

  if (c.kind === 'pending' && c.queued) {
    return [waitingToAsk(c.queued), 'Click to see it. Ask anyway adds no second copy.'];
  }

  if (c.kind === 'pending') {
    const ageMin = (now - c.askedAt) / 60_000;
    const busyNote = s.status === 'busy' ? "It's busy, so your message is still in Claude's queue. " : '';
    return [
      `Asked ${s.name} at ${hhmm(c.askedAt)} (${agoShort(ageMin)}); no reply yet`,
      busyNote + 'Click to see it, or ask anyway.',
    ];
  }

  if (c.kind === 'recent') {
    const ageMin = (now - c.update.ts) / 60_000;
    return [
      `Showing the update from ${hhmm(c.update.ts)} (${agoShort(ageMin)})`,
      'Click to read it. Ask anyway from there.',
    ];
  }

  if (c.kind === 'unchanged') {
    return [
      `Showing the update from ${hhmm(c.update.ts)}: nothing has changed since`,
      'Click to read it. Ask anyway from there.',
    ];
  }

  const targetLabel = s.target.kind === 'tmux' ? `tmux pane ${s.target.label}` : s.target.kind === 'herdr' ? `herdr pane ${s.target.label}` : '';
  const remote = s.machine !== 'local';
  const busyNote = s.status === 'busy' ? " It's busy, so it waits in Claude's queue." : '';

  return [
    `Ask ${s.name} for status (⇧⌘U)`,
    `Types your status prompt into ${targetLabel}${remote ? ', over SSH' : ''}.${busyNote}`,
  ];
}

export function whyLine(name: string, c: StatusChoice, now: number): string {
  if (c.kind === 'recent') {
    const ageMin = (now - c.update.ts) / 60_000;
    return `Showing the status from ${hhmm(c.update.ts)}, which you got ${mins(ageMin)} ago.`;
  }

  if (c.kind === 'unchanged') {
    return `Showing the status from ${hhmm(c.update.ts)}: ${name} hasn't done anything since then (no new messages or tool calls).`;
  }

  if (c.kind === 'pending') {
    if (c.queued) return waitingToAsk(c.queued);
    const ageMin = (now - c.askedAt) / 60_000;
    return `Asked at ${hhmm(c.askedAt)}, ${mins(ageMin)} ago; ${name} hasn't replied yet.`;
  }

  return '';
}

export function moreLine(name: string, c: StatusChoice, now: number, reuseWithinMin: number, busy: boolean): string {
  if (c.kind === 'recent') {
    const base = `Updates under ${reuseWithinMin} minutes old are shown instead of asking again.`;
    if (c.since > 0) {
      return base + ` It has kept working since: ${c.since} new transcript line${c.since === 1 ? '' : 's'}.`;
    }
    return base;
  }

  if (c.kind === 'unchanged') {
    return `Read its transcript up to ${hhmm(now)} · no new lines since ${hhmm(c.update.ts)} · idle the whole time.`;
  }

  if (c.kind === 'pending' && c.queued) {
    return `Asked at ${hhmm(c.askedAt)}. It's typed when the input box is back; Ask anyway adds no second copy.`;
  }

  if (c.kind === 'pending') {
    const busyNote = busy ? "It's busy, so your message is still in Claude's queue. " : '';
    return busyNote + 'Ask anyway types a second copy.';
  }

  return '';
}

export function freshNote(name: string, f: StatusFacts | undefined): string {
  if (!f || !f.gap || !f.last) {
    return '';
  }
  return ` Asked fresh: ${f.gap.reason}, so Switchboard can't be sure ${name} did nothing since ${hhmm(f.last.ts)}.`;
}

export function statusReceipt(o: { at: number; target: string; remote: boolean; busy: boolean; fresh: boolean; note: string }): string {
  const freshTag = o.fresh ? ' (Ask anyway)' : '';
  const remoteTag = o.remote ? ', over SSH' : '';
  const busyNote = o.busy ? " It's busy, so the message waits in Claude's queue until it finishes the current step." : '';

  return `Asked for status at ${hhmm(o.at)}${freshTag}. Typed into ${o.target}${remoteTag}.${busyNote}${o.note}`;
}

export function menuSub(s: Session, m: Machine | undefined, asks: Ask[], f: StatusFacts | undefined, now: number, reuseWithinMin: number, queued?: Queued): string {
  const why = blockedWhy(s, m, asks);
  if (why) {
    return why;
  }

  const c = statusChoice(f, s, m, now, reuseWithinMin, queued);

  if (c.kind === 'pending' && c.queued) {
    return waitingToAsk(c.queued);
  }

  if (c.kind === 'pending') {
    const ageMin = (now - c.askedAt) / 60_000;
    return `Asked ${agoShort(ageMin)}; no reply yet. Shows that`;
  }

  if (c.kind === 'recent') {
    const ageMin = (now - c.update.ts) / 60_000;
    return `Shows the status from ${hhmm(c.update.ts)} (${oldShort(ageMin)})`;
  }

  if (c.kind === 'unchanged') {
    return `Shows the status from ${hhmm(c.update.ts)}: nothing since`;
  }

  if (s.status === 'busy') {
    return "Busy: it waits in Claude's queue";
  }

  return '';
}

/**
 * `switchboard status <agent>` (spec 5.9): the agents named exactly, else by id, else whose name starts with it. Trashed
 * agents never count, ended ones not by prefix. One hit is the agent; main and the window both read it from here.
 */
export function agentsNamed(sessions: Session[], q: string): Session[] {
  const live = sessions.filter((s) => s.trashedAt == null);
  const tiers = [live.filter((s) => s.name === q), live.filter((s) => s.id === q), live.filter((s) => s.status !== 'ended' && s.name.startsWith(q))];
  return tiers.find((hit) => hit.length) ?? [];
}

/** "tmux pane x" or "herdr pane x", as receipts and tooltips name the pane ('' when it's in neither). */
export function paneName(s: Session): string {
  return s.target.kind === 'none' ? '' : `${s.target.kind} pane ${s.target.label}`;
}

/** What askStatus returns when `c` shows something instead of asking (Core's and FakeCore's alike). */
export function shownResult(name: string, c: Exclude<StatusChoice, { kind: 'ask' }>, now: number, reuseWithinMin: number, busy: boolean): AskStatusResult {
  const said = { reason: whyLine(name, c, now), more: moreLine(name, c, now, reuseWithinMin, busy) };
  return c.kind === 'pending' ? { asked: false, shown: c.kind, ...said, askedAt: c.askedAt } : { asked: false, shown: c.kind, ...said, update: c.update };
}

/**
 * The "Asked fresh: …" sentence of a receipt: only when certainty failed because of a gap (spec 5.2), not because the
 * agent visibly did something, and never on Ask anyway. idleAt isn't required: a gap (an app start) can hide it.
 */
export function freshNoteFor(name: string, f: StatusFacts | undefined, s: Session, m: Machine | undefined, fresh: boolean): string {
  if (fresh || !f?.gap || f.since !== 0 || f.busyAfter !== undefined || s.status !== 'idle' || m?.state !== 'connected') return '';
  return freshNote(name, f);
}

// --- The window's other words (spec 5.2, 5.4, 5.8): the card's title, chip and lines, the toasts, the settings preview.

/** The card's title for what it shows. */
export const cardTitle = (kind: Exclude<StatusChoice['kind'], 'ask'>, queued = false): string =>
  kind === 'pending' ? (queued ? 'Waiting to ask' : 'Waiting for its reply') : kind === 'recent' ? 'Recent status' : 'Nothing has changed';

/** The card's age chip: "From 14:02 · 3 min old", or "Asked 14:04 · 1 min ago". */
export function ageChip(c: Exclude<StatusChoice, { kind: 'ask' }>, now: number): string {
  const m = (now - (c.kind === 'pending' ? c.askedAt : c.update.ts)) / 60_000;
  if (c.kind === 'pending') return `Asked ${hhmm(c.askedAt)} · ${agoShort(m)}`;
  return `From ${hhmm(c.update.ts)} · ${oldShort(m)}`;
}

/** "You asked “…” at 13:52" above the update, or '' when the question isn't known. */
export const askedLine = (u: StatusUpdateRef): string => (u.asked ? `You asked “${u.asked.text}” at ${hhmm(u.asked.ts)}` : '');

/** The card's foot: nothing happened in the pane. */
export const nothingTyped = (s: Session): string => `Nothing was typed into ${paneName(s)}.`;

/** The toast after a send whose thread isn't on screen. */
export const sentToast = (s: Session): string =>
  `Asked ${s.name} for status.${s.status === 'busy' ? " It's busy, so it waits in Claude's queue." : ''} The reply shows in Home, and as a panel if you are elsewhere.`;

/** The toast when it can't ask (blocked, or a held send). */
export const cantToast = (name: string, why: string): string => `Can't ask ${name} for status. ${why}`;

/** The status.prompt preview's warning: empty, too long, or ''. */
export function promptWarn(v: string): string {
  if (!v.trim()) return 'Empty: the default is sent.';
  if (v.length > 400) return 'Long prompts work, but a short one gets a short answer.';
  return '';
}

/** Under status.reuseWithinMin: the unchanged rule has no setting (spec 5.8). */
export const UNCHANGED_NOTE = "Not a setting: when Switchboard is certain the agent has done nothing since its last update, it always shows that update. It only does so when it's sure, so there's nothing to turn off. \"Ask anyway\" is always there.";

// --- Home (spec 5.5): the update card's age, the line when Ask for status would show that card, the pending rows.

/** An update card's time and age: "14:02 · 3 min old" (an hour or more: "14:02 · 2h old"). */
export function cardAge(ts: number, now: number): string {
  const m = (now - ts) / 60_000;
  return `${hhmm(ts)} · ${m < 60 ? oldShort(m) : Math.floor(m / 60) + 'h old'}`;
}

/** On the update card Ask for status would show: "Ask for status shows the status from 13:54: …". */
export const showsLine = (name: string, c: Extract<StatusChoice, { kind: 'recent' | 'unchanged' }>, now: number): string =>
  whyLine(name, c, now).replace(/^Showing/, 'Ask for status shows');

/** The tooltip's tail on that card's Ask anyway. */
export const ANYWAY_SENDS = 'Ask anyway sends a new request.';

/** The heading over Home's pending rows. */
export const pendingHeading = (n: number): string => `Asked for status · ${n} · waiting for the reply`;

/** A pending agent's row under Now: when it was asked and why no reply yet, or its prompt still waiting to be typed. */
export function pendingRow(c: Extract<StatusChoice, { kind: 'pending' }>, busy: boolean, now: number): string {
  if (c.queued) return waitingToAsk(c.queued);
  const m = (now - c.askedAt) / 60_000;
  const ago = m < 1 ? 'just now' : m < 60 ? Math.floor(m) + ' min ago' : Math.floor(m / 60) + 'h ' + Math.floor(m % 60) + 'm ago';
  return `Asked for status ${ago}${busy ? ". It's busy, so it's in Claude's queue." : '. Waiting for its reply.'}`;
}

// --- Ask all running (spec 5.7): the confirmation's notes and button, the skip reasons, the result dialog's words.

/** The confirmation's button: asks ticked, updates shown for the rest. */
export const allLabel = (n: number, m: number): string =>
  n && m ? `Ask ${n}, show ${m}` : n ? `Ask ${n} agent${n === 1 ? '' : 's'}` : m ? `Show ${m} update${m === 1 ? '' : 's'}` : 'Done';

/** A pending agent's note: asked and no reply yet, or its prompt still waiting to be typed. */
export const allPendingLine = (c: Extract<StatusChoice, { kind: 'pending' }>): string =>
  c.queued ? waitingToAsk(c.queued) : `asked at ${hhmm(c.askedAt)}, no reply yet`;

/** A recent agent's note: "status from 14:02, 3 min old". */
export const allRecentLine = (u: StatusUpdateRef, now: number): string => `status from ${hhmm(u.ts)}, ${oldShort((now - u.ts) / 60_000)}`;

/** Why a running agent isn't asked at all, in this order; null when it can be. */
export function skipWhy(s: Session, asks: Ask[]): string | null {
  const open = asks.filter((a) => a.sessionId === s.id && a.state === 'open');
  if (open.some((a) => !menuAsk(a))) return 'Waiting on you: answer it instead';
  if (s.target.kind === 'none') return 'Read-only: not in tmux or herdr';
  if (open.some(menuAsk)) return 'At a prompt';
  return null;
}

/** An asked agent's row in the result. */
export const allAskedLine = (s: Session): string => (s.status === 'busy' ? "Busy: it waits in Claude's queue" : `Typed into ${paneName(s)}`);

export const allResultHead = (n: number): string => `Status from ${n} running agent${n === 1 ? '' : 's'}`;

export const allResultLine = (asked: number, shown: number): string =>
  `Asked ${asked}; their replies show in Home as they arrive.${shown ? ` Didn't ask ${shown} again, so nothing was typed into ${shown === 1 ? 'it' : 'them'}.` : ''}`;

/**
 * An archived session comes back once anything happens (spec 6.11): a new message read (lastActivity moves), a new
 * process or back after ending, or going busy. Core's store and FakeCore's patch both apply it; a new ask is the other way back.
 */
export const wokeUp = (old: Session, s: Session): boolean =>
  s.lastActivity > old.lastActivity || s.pid !== old.pid || (old.status === 'ended' && s.status !== 'ended') || (s.status === 'busy' && old.status !== 'busy');
