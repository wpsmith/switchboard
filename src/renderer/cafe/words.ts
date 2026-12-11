// The Café's words (spec 6.3 A3, A6): pure, no DOM or three.js.
import type { Character } from './model';
import { fnv1a32 } from './seed';

export interface SentenceFacts { line: string[]; working: number; relaxing: number; outside: number; signedOut: string[] }

/** The text equivalent: the line in order, then the non-zero counts, then each signed-out machine (A6). */
export function cafeSentence(f: SentenceFacts): string {
  const parts = [f.line.length ? `${f.line.length} waiting in line: ${f.line.join(', ')}.` : 'Nobody in line.'];
  const counts = ([[f.working, 'working'], [f.relaxing, 'relaxing'], [f.outside, 'outside']] as const).filter(([n]) => n > 0);
  if (counts.length) parts.push(`${counts.map(([n, w]) => `${n} ${w}`).join(', ')}.`);
  for (const m of f.signedOut) parts.push(`${m} is signed out.`);
  return parts.join(' ');
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];

/** "‹ordinal› in line" (first … eighth; past the line's eight, just "in line"), then ", blocked on you" (A3). */
export const lineWords = (i: number, blocked: boolean): string =>
  `${ORDINALS[i] ? `${ORDINALS[i]} ` : ''}in line${blocked ? ', blocked on you' : ''}`;

/** Seeded pick of a thanks line by member.id (spec DA3, C2 ruling). */
export function thanksLine(id: string, lines: string[]): string {
  return lines[fnv1a32(id) % lines.length]!;
}

/** Returns "first", "second", ... "eighth", then "9th", "10th", etc. */
export function ordinalWord(i: number): string {
  if (ORDINALS[i]) return ORDINALS[i];
  const n = i + 1;
  const lastDigit = n % 10;
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  if (lastDigit === 1) return `${n}st`;
  if (lastDigit === 2) return `${n}nd`;
  if (lastDigit === 3) return `${n}rd`;
  return `${n}th`;
}

/** State words for a character, as in A3. */
export function stateWords(c: Character, kindWords?: string): string {
  const parts: string[] = [];

  // Base state
  if (c.state === 'queued') {
    parts.push(`${ordinalWord(c.queueIndex!)} in line`);
    if (c.blocked) parts.push('blocked on you');
  } else if (c.state === 'atTable') {
    parts.push('at your table');
  } else if (c.state === 'working') {
    parts.push('working');
  } else if (c.state === 'resting') {
    parts.push('relaxing');
  } else if (c.state === 'outside') {
    parts.push('outside (archived)');
  }

  // Modifiers
  if (c.offline) parts.push('offline');
  if (c.waitingOn) {
    if (c.waitingOn === 'each-other') {
      parts.push('waiting on each other');
    } else {
      const suffix = c.waitingOn.onScreen ? '' : ' (not in the café)';
      const moreSuffix = c.waitingOn.more > 0 ? ` and ${c.waitingOn.more} more` : '';
      parts.push(`waiting on ${c.waitingOn.name}${suffix}${moreSuffix}`);
    }
  }

  // Kind words (lowercased), unless they only say again what's there ("Blocked on you")
  const kind = kindWords?.toLowerCase();
  if (kind && !parts.includes(kind)) parts.push(kind);

  return parts.join(', ');
}

/** Accessible name for a character button (A3). */
export function accessibleName(agent: string, words: string, machineLabel: string, character: string): string {
  return `${agent}, ${words}, on ${machineLabel}. ${character}`;
}

/** Returns the mark type for a character. */
export function markFor(c: Character): '!' | '…' | 'z' | 'thought' | 'link' | 'away' | 'offline' | 'thanks' | null {
  // Offline takes precedence (but after thanks)
  if ((c as any).thanking) return 'thanks';
  if (c.offline) return 'offline';

  // Ask (queued or at table)
  if (c.ask) return '!';

  // Away (outside or away states)
  if (c.state === 'outside') return 'away';
  if (c.state === 'away') return null;

  // Waiting
  if (c.waitingOn) return 'link';

  // Thinking
  if (c.thinking) return 'thought';

  // Working or resting
  if (c.state === 'working') return '…';
  if (c.state === 'resting') return 'z';

  return null;
}

/** HTML escaping for text content. */
function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Returns the mark HTML for DA3. `late`: the ask has been blocked for 10 minutes or more. `thanksText`: the thanks line to show, if mark is 'thanks'. */
export function markHtml(c: Character, kindShort?: string, late = false, thanksText?: string): string {
  const mark = markFor(c);
  if (!mark) return '';

  if (mark === '!') {
    // Ask mark: rank (queued only), bang, and kind
    const rk = c.state === 'queued' && c.queueIndex !== undefined ? `<i class="rk">${c.queueIndex + 1}</i>` : '';
    const ahead = c.ask && !c.ask.blocked;
    const isLead = c.state === 'queued' && c.queueIndex === 0;
    const classes = ['mk', 'ask', ahead ? 'ahead' : '', late ? 'late' : '', isLead ? 'lead' : ''].filter(Boolean).join(' ');
    const bangHtml = '<span class="bang">!</span>';
    const kindHtml = kindShort ? `<span class="w">${esc(kindShort)}</span>` : '';
    return `<div class="${classes}">${rk}${bangHtml}${kindHtml}</div>`;
  }

  if (mark === '…') {
    return '<div class="mk busy"><span></span><span></span><span></span></div>';
  }

  if (mark === 'z') {
    return '<div class="mk idle">z</div>';
  }

  if (mark === 'thought') {
    return '<div class="mk thought">💭</div>';
  }

  if (mark === 'link') {
    return '<div class="mk link">🔗</div>';
  }

  if (mark === 'away') {
    return '<div class="mk away">away</div>';
  }

  if (mark === 'offline') {
    return '<div class="mk away">offline</div>'; // the design's (cafe-scene.js:560): 11 px, like away
  }

  if (mark === 'thanks') {
    return `<div class="mk thanks">${esc(thanksText || 'thank you')}</div>`;
  }

  return '';
}

/**
 * The "+N more inside" chip's label (5.5, the T2.8 ruling): `moreInside` with n when some inside aren't drawn, "‹m› outside"
 * for the away ones it lists, both joined by " · "; '' when it lists nobody.
 */
export function chipLabel(moreInside: string, inside: number, away: number): string {
  return [inside ? moreInside.replace('{n}', String(inside)) : '', away ? `${away} outside` : ''].filter(Boolean).join(' · ');
}

/** Today's tally text (spec 5.16). */
export function tallyText(today: { responses: number; quick: number }): string {
  if (today.responses === 0) return 'Today: nothing answered yet';
  return `Today: ${today.responses} answered, ${today.quick} in under a minute`;
}

/** Level text with progress to next level (spec 5.16). */
export function levelText(progress: { level: number; xp: number; toNext: { have: number; need: number } }): string {
  return `Level ${progress.level} · ${progress.toNext.have} of ${progress.toNext.need} to level ${progress.level + 1}`;
}
