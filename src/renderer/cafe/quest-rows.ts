// The quest log's markup (spec 5.11): pure, no DOM, window, router or home/cards.ts. Each quest's clock is a
// <span data-since> whose text alone changes with the time (R19), so the 30 s tick rewrites only that.
import { ago, esc, minsSince } from '../format';

export interface QuestRow {
  askId: string;
  /** kindOf's icon (trusted markup) and words. */
  icon: string;
  words: string;
  /** The agent's name, or the machine's for a machine ask. */
  agent: string;
  /** Its character's name; '' for a machine ask (the noticeboard). */
  character: string;
  firstLine: string;
  since: number;
  blocked: boolean;
  /** False for an agent past the 25: its quest opens its thread (5.11). */
  hasCharacter: boolean;
}

/** A waiting clock's text, as Home's (`clock`, format.ts). */
export const sinceText = (since: number): string => ago(minsSince(since));

/** The log's header with Home's sort toggle, then one button per quest, in the order given. */
export function questsHtml(rows: QuestRow[], toggle: string): string {
  const head = `<div class="qhead"><h3>Quests <span>· ${rows.length} open</span></h3>${toggle}</div>`;
  if (!rows.length) return `${head}<p class="none">Nothing waiting on you. Enjoy your coffee.</p>`;
  const row = (r: QuestRow, i: number): string => {
    const kind = `${r.blocked && !r.words.startsWith('Blocked') ? 'Blocked · ' : ''}${esc(r.words)}`; // "Blocked on you" says it already
    const who = r.character ? ` <span class="cn">· ${esc(r.character)}</span>` : '';
    return `<li class="${r.blocked ? '' : 'ahead'}"><button type="button" data-quest="${esc(r.askId)}"${r.hasCharacter ? '' : ' title="Opens its thread"'}>` +
      `<span class="n">${i + 1}</span><span class="nm"><b>${esc(r.agent)}</b>${who}</span><span class="t" data-since="${r.since}">${sinceText(r.since)}</span>` +
      `<span class="k">${r.icon}${kind}: ${esc(r.firstLine)}</span></button></li>`;
  };
  return `${head}<ol>${rows.map(row).join('')}</ol>`;
}
