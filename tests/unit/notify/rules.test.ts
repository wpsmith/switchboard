// The notification rules engine (notification rules spec 4): a pure function of the request, the settings and the clock.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addSnooze, decision, resume, snoozeUntil, windowEnd } from '../../../src/main/notify/policy';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { NotifyEvent, Schedule, Settings, Snooze } from '../../../src/shared/types';

const TZ = process.env.TZ;
beforeEach(() => void (process.env.TZ = 'America/New_York'));
afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

const with_ = (notify: Partial<Settings['notify']>): Settings => ({ ...DEFAULT_SETTINGS, notify: { ...DEFAULT_SETTINGS.notify, ...notify } });
const at = (local: string) => new Date(local); // no offset: local time, in TZ
const ctx = (settings: Settings, now: string, extra: { agent?: string; sessionId?: string; muted?: boolean } = {}) => ({ settings, now: at(now), muted: false, ...extra });
const decide = (event: NotifyEvent, c: ReturnType<typeof ctx>) => decision(event, c).delivery;
const sched = (s: Partial<Schedule>): Schedule => ({ name: 'Evenings', on: true, days: [], from: '18:00', to: '08:00', allow: [], ...s });

describe('precedence', () => {
  it('an agent override beats the global delivery, for that agent only', () => {
    const s = with_({ agents: { 'infra-plan': { 'turn-finished': 'badge', blocked: 'off' } } });
    expect(decide('turn-finished', ctx(s, '2026-12-03T12:00', { agent: 'infra-plan' }))).toBe('badge');
    expect(decide('blocked', ctx(s, '2026-12-03T12:00', { agent: 'infra-plan' }))).toBe('off');
    expect(decide('turn-finished', ctx(s, '2026-12-03T12:00', { agent: 'api-refactor' }))).toBe('panel');
    expect(decide('update', ctx(s, '2026-12-03T12:00', { agent: 'infra-plan' }))).toBe('panel');
  });

  it('off stays off under a snooze, a schedule or a mute; nothing turns it back on', () => {
    const s = with_({ delivery: { ...DEFAULT_SETTINGS.notify.delivery, update: 'off' }, snoozes: [{ until: '2026-12-04T00:00' }], schedules: [sched({})] });
    expect(decision('update', ctx(s, '2026-12-03T20:00', { muted: true }))).toEqual({ delivery: 'off' });
  });

  it('a muted session is badge only, and never held for later', () => {
    expect(decision('blocked', ctx(DEFAULT_SETTINGS, '2026-12-03T12:00', { muted: true }))).toEqual({ delivery: 'badge', why: { kind: 'muted', label: 'Muted' } });
  });

  it('informational is badge only by default; finished is a panel', () => {
    expect(decide('info', ctx(DEFAULT_SETTINGS, '2026-12-03T12:00'))).toBe('badge');
    expect(decide('turn-finished', ctx(DEFAULT_SETTINGS, '2026-12-03T12:00'))).toBe('panel');
  });

  it("an agent override that isn't a delivery is ignored", () => {
    const s = with_({ agents: { x: { blocked: 'loud' as never } } });
    expect(decide('blocked', ctx(s, '2026-12-03T12:00', { agent: 'x' }))).toBe('panel+sound');
  });
});

describe('snoozes', () => {
  const s = (list: Snooze[]) => with_({ snoozes: list });

  it('a snooze for everything makes every type badge only until it ends', () => {
    const c = s([{ until: '2026-12-03T13:00' }]);
    expect(decide('update', ctx(c, '2026-12-03T12:59'))).toBe('badge');
    expect(decide('update', ctx(c, '2026-12-03T13:00'))).toBe('panel');
  });

  it('scopes: an agent, a session, some types', () => {
    const c = s([{ until: '2026-12-04T00:00', agent: 'docs-site' }, { until: '2026-12-04T00:00', session: 'S1' }, { until: '2026-12-04T00:00', types: ['update', 'info'] }]);
    expect(decide('went-ahead', ctx(c, '2026-12-03T12:00', { agent: 'docs-site', sessionId: 'S9' }))).toBe('badge');
    expect(decide('went-ahead', ctx(c, '2026-12-03T12:00', { agent: 'api', sessionId: 'S1' }))).toBe('badge');
    expect(decide('went-ahead', ctx(c, '2026-12-03T12:00', { agent: 'api', sessionId: 'S2' }))).toBe('panel');
    expect(decide('update', ctx(c, '2026-12-03T12:00', { agent: 'api', sessionId: 'S2' }))).toBe('badge');
  });

  it('a snoozed blocked ask or reminder is held until the snooze ends; other types are not', () => {
    const c = s([{ until: '2026-12-03T13:00' }]);
    expect(decision('blocked', ctx(c, '2026-12-03T12:00')).holdUntil).toBe(at('2026-12-03T13:00').getTime());
    expect(decision('reminder', ctx(c, '2026-12-03T12:00')).holdUntil).toBe(at('2026-12-03T13:00').getTime());
    expect(decision('update', ctx(c, '2026-12-03T12:00')).holdUntil).toBeUndefined();
    expect(decision('update', ctx(c, '2026-12-03T12:00')).why).toEqual({ kind: 'snooze', label: 'Snoozed' });
  });

  it('entries of the wrong shape, or whose time does not parse, are skipped', () => {
    const c = s([{ until: 'soon' }, null as never, { agent: 'x' } as never, 'x' as never]);
    expect(decide('update', ctx(c, '2026-12-03T12:00', { agent: 'x' }))).toBe('panel');
  });

  it('addSnooze drops ended entries and appends; resume drops the ones with the same scope', () => {
    const now = at('2026-12-03T12:00').getTime();
    const list: Snooze[] = [{ until: '2026-12-03T11:00' }, { until: '2026-12-03T15:00', agent: 'a' }];
    const added = addSnooze(list, { until: '2026-12-03T14:00', types: ['info'] }, now);
    expect(added).toEqual([{ until: '2026-12-03T15:00', agent: 'a' }, { until: '2026-12-03T14:00', types: ['info'] }]);
    expect(resume(added, { agent: 'a' }, now)).toEqual([{ until: '2026-12-03T14:00', types: ['info'] }]);
    expect(resume(added, { types: ['info'] }, now)).toEqual([{ until: '2026-12-03T15:00', agent: 'a' }]);
    expect(addSnooze(added, { until: '2026-12-03T16:00', agent: 'a' }, now)).toEqual([{ until: '2026-12-03T14:00', types: ['info'] }, { until: '2026-12-03T16:00', agent: 'a' }]);
  });

  it('snoozeUntil: an hour, the next 08:00, or until turned back on', () => {
    expect(Date.parse(snoozeUntil('1h', at('2026-12-03T12:10')))).toBe(at('2026-12-03T13:10').getTime());
    expect(Date.parse(snoozeUntil('tomorrow', at('2026-12-03T12:10')))).toBe(at('2026-12-04T08:00').getTime());
    expect(Date.parse(snoozeUntil('tomorrow', at('2026-12-04T02:00')))).toBe(at('2026-12-04T08:00').getTime());
    expect(snoozeUntil('1h', at('2026-12-03T12:10'))).toBe('2026-12-03T13:10:00-05:00'); // local, with its offset
    expect(snoozeUntil('off', at('2026-12-03T12:10'))).toBe('9999-12-31T00:00:00Z');
  });
});

describe('schedules', () => {
  it('a window across midnight covers the evening and the next morning, and ends at `to`', () => {
    const s = sched({});
    expect(windowEnd(s, at('2026-12-03T17:59'))).toBeNull();
    expect(windowEnd(s, at('2026-12-03T18:00'))).toBe(at('2026-12-04T08:00').getTime());
    expect(windowEnd(s, at('2026-12-04T07:59'))).toBe(at('2026-12-04T08:00').getTime());
    expect(windowEnd(s, at('2026-12-04T08:00'))).toBeNull();
  });

  it('belongs to the day it starts: Mon–Fri 18:00–08:00 covers Friday night, not Sunday night', () => {
    const s = sched({ days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
    expect(windowEnd(s, at('2026-12-05T03:00'))).toBe(at('2026-12-05T08:00').getTime()); // Saturday 03:00, Friday's window
    expect(windowEnd(s, at('2026-12-05T20:00'))).toBeNull(); // Saturday evening
    expect(windowEnd(s, at('2026-12-07T03:00'))).toBeNull(); // Monday 03:00 is Sunday's window
    expect(windowEnd(s, at('2026-12-07T19:00'))).toBe(at('2026-12-08T08:00').getTime());
  });

  it('a window within a day, an all-day one, and one that is off', () => {
    expect(windowEnd(sched({ from: '12:00', to: '13:00' }), at('2026-12-03T12:30'))).toBe(at('2026-12-03T13:00').getTime());
    expect(windowEnd(sched({ from: '12:00', to: '13:00' }), at('2026-12-03T13:30'))).toBeNull();
    expect(windowEnd(sched({ from: '00:00', to: '00:00', days: ['sat', 'sun'] }), at('2026-12-05T15:00'))).toBe(at('2026-12-06T00:00').getTime());
    expect(windowEnd(sched({ from: '00:00', to: '00:00', days: ['sat', 'sun'] }), at('2026-12-04T15:00'))).toBeNull();
    expect(windowEnd(sched({ on: false }), at('2026-12-03T20:00'))).toBeNull();
    expect(windowEnd(sched({ from: '7pm' }), at('2026-12-03T20:00'))).toBeNull();
  });

  it('DST: on the spring-forward night a 02:00–03:00 window does not happen; on the fall-back night 01:00–02:00 lasts two hours', () => {
    expect(windowEnd(sched({ from: '02:00', to: '03:00' }), new Date('2027-03-14T07:30:00Z'))).toBeNull(); // 03:30 EDT
    const fall = sched({ from: '01:00', to: '02:00' });
    expect(windowEnd(fall, new Date('2026-11-01T05:30:00Z'))).toBe(Date.parse('2026-11-01T07:00:00Z')); // 01:30 EDT
    expect(windowEnd(fall, new Date('2026-11-01T06:30:00Z'))).toBe(Date.parse('2026-11-01T07:00:00Z')); // 01:30 EST, the second time
    // A window across midnight on the fall-back night still ends at 08:00 local.
    expect(windowEnd(sched({}), new Date('2026-11-01T12:00:00Z'))).toBe(Date.parse('2026-11-01T13:00:00Z')); // 07:00 EST
  });

  it('quiet hours are the first schedule, "Quiet hours", with days and allow', () => {
    const s = with_({ quiet: { on: true, from: '22:00', to: '07:00', days: [], allow: [] } });
    expect(decision('update', ctx(s, '2026-12-03T23:00'))).toEqual({ delivery: 'badge', why: { kind: 'schedule', label: 'Quiet hours' } });
    expect(decision('blocked', ctx(s, '2026-12-03T23:00')).holdUntil).toBe(at('2026-12-04T07:00').getTime());
    const allow = with_({ quiet: { on: true, from: '22:00', to: '07:00', days: [], allow: ['blocked'] } });
    expect(decide('blocked', ctx(allow, '2026-12-03T23:00'))).toBe('panel+sound');
  });

  it('notify.quiet.days and notify.quiet.allow: quiet hours on the days they start, letting the allowed events through', () => {
    const s = with_({ quiet: { on: true, from: '22:00', to: '07:00', days: ['fri'], allow: ['failed'] } });
    expect(decide('update', ctx(s, '2026-12-04T23:00'))).toBe('badge'); // Friday
    expect(decide('update', ctx(s, '2026-12-05T06:00'))).toBe('badge'); // Friday's window, on Saturday
    expect(decide('update', ctx(s, '2026-12-03T23:00'))).toBe('panel'); // Thursday
    expect(decide('failed', ctx(s, '2026-12-04T23:00'))).toBe('panel+sound');
  });

  it('notify.schedules: a schedule that covers now is badge only, except the events it allows', () => {
    const s = with_({ schedules: [sched({ allow: ['failed'] })] });
    expect(decision('went-ahead', ctx(s, '2026-12-03T20:00'))).toEqual({ delivery: 'badge', why: { kind: 'schedule', label: 'Evenings' } });
    expect(decide('failed', ctx(s, '2026-12-03T20:00'))).toBe('panel+sound');
    expect(decide('went-ahead', ctx(s, '2026-12-03T12:00'))).toBe('panel');
  });
});
