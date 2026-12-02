import { describe, expect, it } from 'vitest';
import { isBackground } from '../../src/main/background';

describe('isBackground', () => {
  it('is off by default, so the installed app shows its window', () => {
    expect(isBackground({})).toBe(false);
    expect(isBackground({ SWITCHBOARD_BACKGROUND: '' })).toBe(false);
    expect(isBackground({ SWITCHBOARD_BACKGROUND: '0' })).toBe(false);
    expect(isBackground({ SWITCHBOARD_BACKGROUND: 'true' })).toBe(false);
  });
  it('is on only for the test runs flag', () => {
    expect(isBackground({ SWITCHBOARD_BACKGROUND: '1' })).toBe(true);
  });
});
