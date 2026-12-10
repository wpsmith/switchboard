// The Café's words (spec 6.3 A3, A6): pure, no DOM or three.js.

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
