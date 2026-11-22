import type { Ask, ThreadItem } from '../../shared/types';

/**
 * A message typed in the session's terminal closes only the most recent open ask
 * of that session that was raised before it (spec 6.4). Reviews and machine
 * sign-ins have their own closing rules. Returns the asks it changed.
 */
export function closeOnUserMessage(open: Ask[], item: ThreadItem, now: number): Ask[] {
  if (item.kind !== 'user' || item.source === 'app') return [];
  const candidates = open.filter(
    (a) =>
      a.state === 'open' &&
      a.sessionId === item.sessionId &&
      a.since <= item.ts &&
      a.kind !== 'review' &&
      a.kind !== 'machine'
  );
  if (candidates.length === 0) return [];
  const newest = candidates.reduce((a, b) => (b.since >= a.since ? b : a)); // a tie goes to the later-raised ask
  return [{ ...newest, state: 'answered-in-terminal', answerItemId: item.id, closedAt: now }];
}

/**
 * Any user message, typed in the terminal or sent from the app, closes every open failure ask
 * of its session raised before it (home feed spec 5.8). Returns the asks it changed.
 */
export function closeFailures(open: Ask[], item: ThreadItem, now: number): Ask[] {
  if (item.kind !== 'user') return [];
  const state = item.source === 'app' ? 'answered' : 'answered-in-terminal';
  return open
    .filter((a) => a.state === 'open' && a.kind === 'failure' && a.sessionId === item.sessionId && a.since <= item.ts)
    .map((a) => ({ ...a, state, answerItemId: item.id, closedAt: now }));
}

/**
 * An AskUserQuestion menu answered with keys in the terminal: the tool_result for its tool use
 * closes the prompt's asks, unless the app answered first (Ruling 20). Returns the asks it changed.
 */
export function closeOnToolResult(open: Ask[], sessionId: string, promptItemId: string, now: number): Ask[] {
  return open
    .filter((a) => a.state === 'open' && a.kind === 'question-prompt' && a.sessionId === sessionId && a.itemId === promptItemId)
    .map((a) => ({ ...a, state: 'answered-in-terminal' as const, closedAt: now }));
}

export function answerFromApp(ask: Ask, item: ThreadItem, now: number): Ask {
  return { ...ask, state: 'answered', answerItemId: item.id, closedAt: now };
}

export function markHandled(ask: Ask, now: number): Ask {
  return { ...ask, state: 'handled', closedAt: now };
}

/** An ask read from the start of a transcript comes in handled if it's over 48 h old (spec 6.2, Ruling 21). */
export const STALE_MS = 48 * 3_600_000;
export function fromHistory(ask: Ask, now: number): Ask {
  return now - ask.since > STALE_MS ? markHandled(ask, now) : ask;
}

export function reopen(ask: Ask): Ask {
  return { ...ask, state: 'open', answerItemId: null, closedAt: null };
}
