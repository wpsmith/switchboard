import { describe, expect, it } from 'vitest';
import { themeFromCss } from '../../../src/renderer/claude/theme';

const VARS: Record<string, string> = { '--win': '#181B20', '--ink': '#E4E7EB', '--ink-3': '#959EA9', '--teal': '#3DBDB0', '--late': '#FF8F66', '--line': '#2E333B' };
const get = (n: string) => ` ${VARS[n] ?? ''} `; // getPropertyValue keeps the space after the colon

describe('themeFromCss', () => {
  it('takes its colours from the palette variables', () => {
    const t = themeFromCss(get, true);
    expect(t.colors['editorError.foreground']).toBe('#FF8F66');
    expect(t.colors['editor.background']).toBe('#181B20');
    expect(t.colors['editor.foreground']).toBe('#E4E7EB');
    expect(t.colors['editorLineNumber.foreground']).toBe('#959EA9');
    expect(t.colors['editor.selectionBackground']).toBe('#2E333B');
    expect(t.rules).toContainEqual({ token: 'string.value.json', foreground: '3DBDB0' });
  });

  it('builds on vs-dark when dark and vs when light', () => {
    expect(themeFromCss(get, true).base).toBe('vs-dark');
    expect(themeFromCss(get, false).base).toBe('vs');
  });
});
