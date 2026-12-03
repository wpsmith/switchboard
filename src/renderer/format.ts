// Time words used across the UI, ported from the prototype. Ages are in minutes.
import { clockStyle } from '../shared/clock';

export const ago = (m: number): string =>
  m < 1 ? 'now' : m < 60 ? `${Math.floor(m)}m` : m < 1440 ? `${Math.floor(m / 60)}h ${Math.floor(m % 60)}m` : `${Math.floor(m / 1440)}d`;

/** A count and its noun, singular for 1: "1 update", "2 updates", "0 agents". */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const agoShort = (m: number): string => (m >= 60 && m < 1440 ? `${Math.floor(m / 60)}h` : ago(m));

/** The clock time of an epoch-ms timestamp, 24-hour, as in receipts ("09:18"). */
// One formatter: toLocaleTimeString builds a new one per call, which was the costliest thing in a feed redraw.
const HHMM = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const hhmm = (ts: number): string => HHMM.format(ts);

/** Minutes from `ts` (epoch ms) to now. */
export const minsSince = (ts: number): number => (Date.now() - ts) / 60_000;

/** A feed row's time (the home mockup's `when`): "12m" or "2h" today, "yesterday 16:00" before midnight. */
export function when(ts: number): string {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  return ts < midnight.getTime() ? `yesterday ${hhmm(ts)}` : agoShort(minsSince(ts));
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A backup's time (the Claude settings mockup's `when`): "Today 14:03", "Yesterday 14:03" or "21 Nov 14:03". */
export function stamp(ts: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const dd = Math.round((day(now) - day(ts)) / 864e5), d = new Date(ts);
  return dd === 0 ? `Today ${hhmm(ts)}` : dd === 1 ? `Yesterday ${hhmm(ts)}` : `${d.getDate()} ${MON[d.getMonth()]} ${hhmm(ts)}`;
}

/** A path under the home folder, shown with ~. */
export const home = (p: string): string => p.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The waiting clock (prototype marker 5): amber for the first hour, then red; the ring fills with clockStyle. */
export function clock(since: number): string {
  const m = minsSince(since);
  const { pct, tone } = clockStyle(m);
  return `<span class="clock ${tone === 'red' ? 'l' : 'w'}" style="--p:${pct}">${ago(m)}</span>`;
}
