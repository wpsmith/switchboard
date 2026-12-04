import type { DayName, NotifyEvent, Delivery, Schedule, Settings, Snooze } from '../../shared/types';

export interface Decision {
  delivery: Delivery;
  /** What made it badge only. */
  why?: { kind: 'muted' | 'snooze' | 'schedule'; label: string };
  /** A blocked ask (or its reminder) held by a snooze or schedule gets its panel then, if it's still open (spec 5). */
  holdUntil?: number;
}

export interface RuleContext {
  muted: boolean;
  settings: Settings;
  now: Date;
  /** The session's name: an agent's rules follow it across machines and restarts. */
  agent?: string;
  sessionId?: string | null;
}

const DELIVERIES: readonly Delivery[] = ['panel+sound', 'panel', 'badge', 'off'];
const DAYS: readonly DayName[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']; // Date.getDay() order
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** How `event` is delivered, by the notification rules (spec 4): the first that applies of off, muted, a snooze, a schedule. */
export function decision(event: NotifyEvent, ctx: RuleContext): Decision {
  const n = ctx.settings.notify;
  const own = ctx.agent ? n.agents?.[ctx.agent]?.[event] : undefined;
  const configured = own && DELIVERIES.includes(own) ? own : n.delivery[event];
  if (configured === 'off') return { delivery: 'off' };
  if (ctx.muted) return { delivery: 'badge', why: { kind: 'muted', label: 'Muted' } };
  const t = ctx.now.getTime();
  const held = (until: number) => (event === 'blocked' || event === 'reminder' ? { holdUntil: until } : {});
  const snooze = list<Snooze>(n.snoozes).find((s) => Date.parse(s.until) > t && covers(s, event, ctx));
  if (snooze) return { delivery: 'badge', why: { kind: 'snooze', label: 'Snoozed' }, ...held(Date.parse(snooze.until)) };
  for (const s of schedules(n)) {
    if (Array.isArray(s.allow) && s.allow.includes(event)) continue;
    const end = windowEnd(s, ctx.now);
    if (end !== null) return { delivery: 'badge', why: { kind: 'schedule', label: s.name || 'Quiet hours' }, ...held(end) };
  }
  return { delivery: configured };
}

/** decision()'s delivery alone. */
export const decide = (event: NotifyEvent, ctx: RuleContext): Delivery => decision(event, ctx).delivery;

const covers = (s: Snooze, event: NotifyEvent, ctx: RuleContext): boolean =>
  (!s.agent || s.agent === ctx.agent) && (!s.session || s.session === ctx.sessionId) && (!Array.isArray(s.types) || !s.types.length || s.types.includes(event));

/** Quiet hours, then notify.schedules. */
const schedules = (n: Settings['notify']): Schedule[] => [{ name: 'Quiet hours', ...n.quiet }, ...list<Schedule>(n.schedules)];

const minutes = (t: unknown): number | null => {
  const m = typeof t === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * When the window of `s` that covers `now` ends (ms), or null. A window starts at `from` on a day in `days` (empty:
 * every day) and ends at the next `to`, so it belongs to the day it starts; `from` = `to` is 24 hours. Local
 * wall-clock times through Date's setters, so a DST night needs nothing special.
 */
export function windowEnd(s: Schedule, now: Date): number | null {
  const from = minutes(s.from), to = minutes(s.to);
  if (!s.on || from === null || to === null) return null;
  const days = Array.isArray(s.days) ? s.days : [];
  for (const back of [0, 1]) {
    const start = new Date(now);
    start.setDate(start.getDate() - back);
    start.setHours(Math.floor(from / 60), from % 60, 0, 0);
    if (days.length && !days.includes(DAYS[start.getDay()])) continue;
    const end = new Date(start);
    if (to <= from) end.setDate(end.getDate() + 1);
    end.setHours(Math.floor(to / 60), to % 60, 0, 0);
    if (start <= now && now < end) return end.getTime();
  }
  return null;
}

const sameSet = (a: unknown, b: unknown): boolean =>
  JSON.stringify([...(Array.isArray(a) ? a : [])].sort()) === JSON.stringify([...(Array.isArray(b) ? b : [])].sort());
const sameScope = (a: Partial<Snooze>, b: Partial<Snooze>): boolean => (a.agent ?? '') === (b.agent ?? '') && (a.session ?? '') === (b.session ?? '') && sameSet(a.types, b.types);

/** The snoozes without ended ones and the ones with `target`'s scope (Resume). */
export const resume = (snoozes: Snooze[], target: Partial<Snooze>, now: number): Snooze[] =>
  list<Snooze>(snoozes).filter((s) => Date.parse(s.until) > now && !sameScope(s, target));

/** The snoozes with `s` in place of any with its scope, and without ended ones. */
export const addSnooze = (snoozes: Snooze[], s: Snooze, now: number): Snooze[] => [...resume(snoozes, s, now), s];

const pad = (n: number): string => String(n).padStart(2, '0');
/** An ISO time in local time with its offset, as settings.json shows it: 2026-12-03T13:10:00-05:00. */
function isoLocal(d: Date): string {
  const o = -d.getTimezoneOffset(), a = Math.abs(o);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${o < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** When a snooze picked now ends: in an hour, at the next 08:00, or ('off') when it's turned back on. */
export function snoozeUntil(choice: '1h' | 'tomorrow' | 'off', now: Date): string {
  if (choice === 'off') return '9999-12-31T00:00:00Z';
  if (choice === '1h') return isoLocal(new Date(now.getTime() + 3_600_000));
  const d = new Date(now);
  d.setHours(8, 0, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return isoLocal(d);
}

export function soundFor(event: NotifyEvent): 'Sosumi' | 'Glass' | null {
  if (event === 'blocked' || event === 'failed' || event === 'not-sent') {
    return 'Sosumi';
  }
  if (event === 'update' || event === 'turn-finished') {
    return 'Glass';
  }
  return null;
}

export function autoCloseMs(event: NotifyEvent): number | null {
  if (event === 'blocked' || event === 'failed' || event === 'not-sent') {
    return null;
  }
  if (event === 'turn-finished') {
    return 15000;
  }
  if (event === 'went-ahead') {
    return 9000;
  }
  // reminder, update, machine default to some reasonable value
  return 9000;
}
