import { describe, expect, test } from 'vitest';
import { ago, agoShort, hhmm } from '../../../src/renderer/format';

describe('format', () => {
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
});
