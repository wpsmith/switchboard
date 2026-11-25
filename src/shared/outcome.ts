import type { Ask } from './types';

/** What the pane shows after a key answer: the ask's prompt gone, still up, or a different prompt in its place. */
export type Outcome = 'closed' | 'open' | 'other';

export const STILL_WAITING = 'Still waiting — the prompt is still on screen';

/** The background agent (a teammate of the session) that raised a prompt: its context reads "… · from the <name> agent". */
export function backgroundAgent(context: string): string | null {
  return /· from the (.+?) agent\b/.exec(context)?.[1] ?? null;
}

/** The outcome line for the receipt: "Approved — the prompt closed and Claude carried on." and the like. */
export function outcomeText(ask: Ask, optionIndex: number, o: Outcome): string {
  if (o === 'open') return `${STILL_WAITING}.`;
  const agent = backgroundAgent(ask.context);
  const verb = ask.kind === 'question-prompt' ? 'Answered' : /^no\b/i.test(ask.options[optionIndex] ?? '') ? 'Declined' : 'Approved';
  const went = o === 'other' ? 'the prompt closed, and a different prompt is on screen now'
    : verb === 'Declined' ? 'the prompt closed'
    : `the prompt closed and ${agent ? `the ${agent} agent` : 'Claude'} carried on`;
  return `${verb} — ${went}.${agent ? " Its output shows in that agent's own view, not this thread." : ''}`;
}
