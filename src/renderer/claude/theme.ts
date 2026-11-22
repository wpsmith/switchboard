// Monaco's light and dark themes, built from styles.css's palette variables so the editor matches the app.
import type { editor } from 'monaco-editor/editor/editor.api';

/** `get` reads a custom property (getComputedStyle(...).getPropertyValue); `dark` picks the base theme. */
export function themeFromCss(get: (name: string) => string, dark: boolean): editor.IStandaloneThemeData {
  const v = (n: string) => get(n).trim();
  return {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [{ token: 'string.value.json', foreground: v('--teal').replace('#', '') }],
    colors: {
      'editor.background': v('--win'),
      'editor.foreground': v('--ink'),
      'editorLineNumber.foreground': v('--ink-3'),
      'editorError.foreground': v('--late'),
      'editor.selectionBackground': v('--line')
    }
  };
}
