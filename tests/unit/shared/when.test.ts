import { describe, expect, it } from 'vitest';
import { evalWhen } from '../../../src/shared/when';

describe('evalWhen', () => {
  it('handles && and !', () => expect(evalWhen('a && !b', { a: true })).toBe(true));
  it('handles || and parentheses', () => expect(evalWhen('(a || b) && c', { b: true, c: true })).toBe(true));
  it('binds && tighter than ||', () => expect(evalWhen('a || b && c', { a: true })).toBe(true));
  it('is false for a malformed expression', () => {
    expect(evalWhen('a &&', { a: true })).toBe(false);
    expect(evalWhen('(a', { a: true })).toBe(false);
    expect(evalWhen('a b', { a: true, b: true })).toBe(false);
    expect(evalWhen('a & b', { a: true, b: true })).toBe(false);
  });
  it('is true for an empty or undefined expression', () => {
    expect(evalWhen(undefined, {})).toBe(true);
    expect(evalWhen('  ', {})).toBe(true);
  });
  it('treats an unknown key as false, including inherited names', () => {
    expect(evalWhen('nope', {})).toBe(false);
    expect(evalWhen('toString', {})).toBe(false);
  });
  it('accepts namespaced plugin keys', () => expect(evalWhen('plugin.teams.ready', { 'plugin.teams.ready': true })).toBe(true));
});
