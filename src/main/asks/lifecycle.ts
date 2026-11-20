import type { Ask, ThreadItem } from '../../shared/types';

/**
 * A message typed in the session's terminal closes only the most recent open ask
 * of that session that was raised before it (spec 6.4). Reviews and machine
 * sign-ins have their own closing rules. Returns the asks it changed.
 */
export function closeOnUserMessage(open: Ask[], item: ThreadItem): Ask[] {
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
  const newest = candidates.reduce((a, b) => (b.since > a.since ? b : a));
  return [{ ...newest, state: 'answered-in-terminal', answerItemId: item.id }];
}

export function answerFromApp(ask: Ask, item: ThreadItem): Ask {
  return { ...ask, state: 'answered', answerItemId: item.id };
}

export function markHandled(ask: Ask): Ask {
  return { ...ask, state: 'handled' };
}

export function reopen(ask: Ask): Ask {
  return { ...ask, state: 'open', answerItemId: null };
}
