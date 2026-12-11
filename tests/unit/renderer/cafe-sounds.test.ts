// Pure soundGate logic (spec §5.13): sounds only while on, shown, focused and visible; at most one every 2 s; never for 'place'.
import { describe, test, expect } from 'vitest';
import { soundGate } from '../../../src/renderer/cafe/sounds';

const OK = { on: true, shown: true, focused: true, visible: true, now: 3000, last: 0, move: 'enter' as const };

describe('soundGate', () => {
  test('sounds only while on, shown, focused and visible', () => {
    for (const k of ['on', 'shown', 'focused', 'visible']) {
      expect(soundGate({ ...OK, [k]: false })).toBe(false);
    }
    expect(soundGate(OK)).toBe(true);
  });

  test('at most one every 2 s; never for place', () => {
    expect(soundGate({ ...OK, now: 1999, last: 0 })).toBe(false);
    expect(soundGate({ ...OK, now: 2000, last: 0 })).toBe(true);
    expect(soundGate({ ...OK, move: 'place' })).toBe(false);
  });
});
