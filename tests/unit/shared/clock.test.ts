import { describe, it, expect } from 'vitest';
import { clockStyle } from '../../../src/shared/clock';

describe('clockStyle', () => {
  it('returns 25% and amber for 30 minutes', () => {
    const result = clockStyle(30);
    expect(result).toEqual({ pct: 25, tone: 'amber' });
  });

  it('returns red tone for 60 minutes', () => {
    const result = clockStyle(60);
    expect(result.tone).toBe('red');
  });

  it('returns 100% for 500 minutes', () => {
    const result = clockStyle(500);
    expect(result.pct).toBe(100);
  });
});
