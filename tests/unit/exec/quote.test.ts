import { describe, expect, test } from 'vitest';
import { shq, dq, slug, finalSlug } from '../../../src/main/exec/quote';

describe('shq', () => {
  test('escapes single quotes', () => {
    expect(shq("it's")).toBe(`'it'\\''s'`);
  });

  test('preserves leading tilde', () => {
    expect(shq('~/Projects/personal/assistant')).toBe(`~/'Projects/personal/assistant'`);
  });
});

describe('dq', () => {
  test('escapes double quotes, dollar signs, backticks, and backslashes', () => {
    expect(dq('a "b" $c `d` \\e')).toBe('"a \\"b\\" \\$c \\`d\\` \\\\e"');
  });
});

describe('slug', () => {
  test('converts to lowercase kebab case with trailing dash', () => {
    expect(slug('My Fix Session!!')).toBe('my-fix-session-');
  });
});

describe('finalSlug', () => {
  test('converts to lowercase kebab case without trailing dash', () => {
    expect(finalSlug('My Fix Session!!')).toBe('my-fix-session');
  });

  test('falls back to session for empty slug', () => {
    expect(finalSlug('---')).toBe('session');
  });
});
