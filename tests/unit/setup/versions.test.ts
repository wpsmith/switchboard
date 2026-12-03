// Version parsing and comparison (setup spec 3.2), against the outputs captured in tests/fixtures/setup/.
import { describe, expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { newer, parseVersion } from '../../../src/main/setup/detect';

const fixture = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../fixtures/setup', f), 'utf8');

describe('parseVersion', () => {
  test('reads each tool\'s own output', () => {
    expect(parseVersion('claude', fixture('claude-version.txt'))).toBe('2.1.334');
    expect(parseVersion('tmux', fixture('tmux-version.txt'))).toBe('3.5a');
    expect(parseVersion('herdr', fixture('herdr-version.txt'))).toBe('0.9.1');
    expect(parseVersion('gh', fixture('gh-version.txt'))).toBe('2.96.0');
  });

  test('null on anything else', () => {
    expect(parseVersion('claude', 'Claude Code')).toBeNull();
    expect(parseVersion('tmux', 'usage: tmux [-2CDlNuVv]')).toBeNull();
    expect(parseVersion('herdr', 'herdr-core 1.0')).toBeNull();
    expect(parseVersion('gh', '')).toBeNull();
    expect(parseVersion('gh', 'tmux 3.5')).toBeNull();
  });
});

describe('newer(a, b): b is newer than a', () => {
  test('dotted numbers compare as numbers', () => {
    expect(newer('2.96.0', '2.106.0')).toBe(true);
    expect(newer('2.106.0', '2.96.0')).toBe(false);
    expect(newer('0.9', '0.9.1')).toBe(true);
    expect(newer('0.9.1', '0.9.1')).toBe(false);
    expect(newer('0.9.0', '0.9')).toBe(false);
  });

  test('a trailing letter sorts after the bare number: 3.5 < 3.5a < 3.5b < 3.6', () => {
    expect(newer('3.5', '3.5a')).toBe(true);
    expect(newer('3.5a', '3.5b')).toBe(true);
    expect(newer('3.5a', '3.6')).toBe(true);
    expect(newer('3.5a', '3.5')).toBe(false);
    expect(newer('3.6', '3.5a')).toBe(false);
  });

  test('next-… and other suffixes are never newer, and nothing is newer than what can\'t be read', () => {
    expect(newer('3.5', 'next-3.6')).toBe(false);
    expect(newer('3.5', '3.6-rc1')).toBe(false);
    expect(newer('next-3.6', '3.8')).toBe(false);
  });
});
