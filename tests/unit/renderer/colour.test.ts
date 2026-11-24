import { describe, expect, test } from 'vitest';
import { PALETTES, type Tokens } from '../../../src/shared/appearance';
import { mix, DERIVE, setToken, TEXT_PAIRS, failingPairs, closeColours } from '../../../src/renderer/colour';

describe('mix', () => {
  test('t=0 returns first color', () => {
    expect(mix('#000000', '#FFFFFF', 0)).toBe('#000000');
  });

  test('t=1 returns second color', () => {
    expect(mix('#000000', '#FFFFFF', 1)).toBe('#FFFFFF');
  });
});

describe('DERIVE', () => {
  test('has 30 entries', () => {
    expect(Object.keys(DERIVE)).toHaveLength(30);
  });

  test('brand derives from teal', () => {
    const result = DERIVE.brand.f(PALETTES[1].light, false);
    expect(result).toBe(PALETTES[1].light.teal);
  });

  test('on-ink derives to win', () => {
    const result = DERIVE['on-ink'].f(PALETTES[0].light, false);
    expect(result).toBe(PALETTES[0].light.win);
  });
});

describe('setToken', () => {
  test('updates teal and auto-recomputes dependent tokens', () => {
    const v: Tokens = { ...PALETTES[0].light };
    const pinned = new Set<string>();
    setToken(v, pinned, false, 'teal', '#3355AA');

    // Check that teal was set
    expect(v.teal).toBe('#3355AA');

    // Check that derived tokens were recomputed
    expect(v['teal-soft']).toBe(DERIVE['teal-soft'].f(v, false));
    expect(v['col-now']).toBe(DERIVE['col-now'].f(v, false));
    expect(v.brand).toBe(DERIVE.brand.f(v, false));
    expect(v.focus).toBe(DERIVE.focus.f(v, false));

    // Check that non-dependent tokens kept their input values
    const original = PALETTES[0].light;
    expect(v.page).toBe(original.page);
    expect(v['wait-soft']).toBe(original['wait-soft']);
  });

  test('pinned tokens are not recomputed', () => {
    const v: Tokens = { ...PALETTES[0].light };
    const pinned = new Set<string>(['teal-soft']);
    const originalTealSoft = v['teal-soft'];

    setToken(v, pinned, false, 'teal', '#3355AA');

    // teal-soft should keep its original value since it's pinned
    expect(v['teal-soft']).toBe(originalTealSoft);
  });

  test('setting a derived token directly adds it to pinned', () => {
    const v: Tokens = { ...PALETTES[0].light };
    const pinned = new Set<string>();

    setToken(v, pinned, false, 'teal-soft', '#AABBCC');

    expect(v['teal-soft']).toBe('#AABBCC');
    expect(pinned.has('teal-soft')).toBe(true);
  });
});

describe('TEXT_PAIRS', () => {
  test('has 14 pairs', () => {
    expect(TEXT_PAIRS).toHaveLength(14);
  });
});

describe('failingPairs', () => {
  test('returns empty array for passing palette', () => {
    const result = failingPairs(PALETTES[0].light);
    expect(result).toEqual([]);
  });

  test('detects failing pairs', () => {
    const v: Tokens = { ...PALETTES[0].light, 'ink-3': '#AAAAAA' };
    const result = failingPairs(v);

    const failing = result.find((p) => p.fg === 'ink-3' && p.bg === 'win');
    expect(failing).toBeDefined();
    expect(failing!.ratio).toBeLessThan(4.5);
  });
});

describe('closeColours', () => {
  test('returns empty array for well-separated colors', () => {
    const result = closeColours(PALETTES[0].light);
    expect(result).toEqual([]);
  });

  test('detects close colors', () => {
    const v: Tokens = { ...PALETTES[0].light, late: '#BA3E0C' };
    const result = closeColours(v);

    const close = result.find((c) => c.a === 'wait' && c.b === 'late');
    expect(close).toBeDefined();
    expect(close!.kinds).toContain('deuteranopia');
  });
});
