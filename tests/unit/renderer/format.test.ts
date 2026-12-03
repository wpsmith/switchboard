import { describe, expect, test } from 'vitest';
import { ago, agoShort, hhmm, plural, stamp } from '../../../src/renderer/format';

describe('format', () => {
  test('plural: singular for one, plural otherwise (the Overview said "1 updates you asked for")', () => {
    expect(plural(1, 'update')).toBe('1 update');
    expect(plural(2, 'update')).toBe('2 updates');
    expect(plural(0, 'agent')).toBe('0 agents');
  });

  test('ago counts minutes, then hours and minutes, then days', () => {
    expect(ago(0.5)).toBe('now');
    expect(ago(42)).toBe('42m');
    expect(ago(130)).toBe('2h 10m');
    expect(ago(3 * 1440 + 5)).toBe('3d');
  });

  test('agoShort drops the minutes once it is in hours', () => {
    expect(agoShort(42)).toBe('42m');
    expect(agoShort(130)).toBe('2h');
    expect(agoShort(2 * 1440)).toBe('2d');
  });

  test('hhmm is the 24-hour clock time', () => {
    expect(hhmm(new Date(2026, 10, 19, 9, 5).getTime())).toBe('09:05');
    expect(hhmm(new Date(2026, 10, 19, 14, 8).getTime())).toBe('14:08');
  });

  test('stamp says Today or Yesterday by the calendar day, then the date', () => {
    const now = new Date(2026, 10, 21, 0, 30).getTime();
    expect(stamp(new Date(2026, 10, 21, 0, 5).getTime(), now)).toBe('Today 00:05');
    expect(stamp(new Date(2026, 10, 20, 23, 59).getTime(), now)).toBe('Yesterday 23:59');
    expect(stamp(new Date(2026, 10, 19, 14, 3).getTime(), now)).toBe('19 Nov 14:03');
  });
});
