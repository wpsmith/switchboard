export type ScreenState = 'input' | 'busy' | 'menu' | 'trust' | 'permission' | 'unknown';

/**
 * Classifies the current Claude screen state from tmux/herdr capture output.
 * Matches on the last 15 non-empty lines only.
 */
export function classifyScreen(text: string): ScreenState {
  if (!text.trim()) return 'unknown';

  const allLines = text.split('\n');
  const nonEmpty = allLines.filter((l) => l.trim().length > 0);
  const lines = nonEmpty.slice(-15);

  // Check if input box is present (with NBSP U+00A0)
  const rule = (l: string) => /^─{20,}/.test(l) && /─\s*$/.test(l);
  const hasInputBox = lines.some((l, i) => {
    // Line starts with ❯ followed by space or end, but not a numbered option like "❯ 1. "
    if (!/^❯(\s|$)/.test(l) || /^❯\s\d+\.\s/.test(l)) return false;
    // Must have rules above and below
    return i > 0 && rule(lines[i - 1]) && rule(lines[i + 1] ?? '');
  });

  if (hasInputBox) {
    // Check if busy (contains "esc to interrupt" in footer)
    const hasBusyMarker = lines.some((l) => l.includes('esc to interrupt'));
    return hasBusyMarker ? 'busy' : 'input';
  }

  // No input box means it's showing a menu or prompt
  const content = lines.join('\n');

  // Trust prompt
  if (content.includes('Quick safety check: Is this a project you created or one you trust?')) {
    return 'trust';
  }

  // Permission prompt
  if (content.includes('Do you want to proceed?')) {
    return 'permission';
  }

  // Other menus (question prompts, held message, etc.)
  // Look for menu markers: numbered options, navigation hints, or "Held message"
  const hasMenuMarkers =
    content.includes('Enter to select · ↑/↓ to navigate') ||
    content.includes('☐') ||
    content.includes('Held message from another session') ||
    lines.some((l) => /^❯\s\d+\.\s/.test(l) || /^\s+\d+\.\s/.test(l));

  if (hasMenuMarkers) {
    return 'menu';
  }

  return 'unknown';
}

/**
 * Returns true if text can be typed into this screen state (input or busy).
 */
export function canType(s: ScreenState): boolean {
  return s === 'input' || s === 'busy';
}

/**
 * Extracts the option labels from a menu, trust, or permission screen.
 * Returns empty array for non-menu screens.
 */
export function promptOptions(text: string): string[] {
  const state = classifyScreen(text);
  if (state !== 'menu' && state !== 'trust' && state !== 'permission') {
    return [];
  }

  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  const options: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Numbered options: "❯ 1. Yes" or "  2. No" or "1. Yes"
    const numberedMatch = line.match(/^\s*❯?\s*\d+\.\s+(.+)$/);
    if (numberedMatch) {
      options.push(numberedMatch[1].trim());
      continue;
    }

    // Trust/held message options: "❯ No, exit" or "  Yes, I trust this folder"
    // These come after the prompt text and before the help line
    if (state === 'trust' || (state === 'menu' && text.includes('Held message'))) {
      // Look for lines starting with ❯ or just indented text after the prompt
      if (line.match(/^\s*❯\s+(.+)$/)) {
        const label = line.match(/^\s*❯\s+(.+)$/)![1].trim();
        options.push(label);
      } else if (i > 0 && lines[i - 1].match(/^\s*❯\s+/) && line.match(/^\s{2,}(.+)$/)) {
        // Continuation line after ❯ option
        const label = line.trim();
        options.push(label);
      }
    }
  }

  return options;
}

/**
 * Returns the text currently in Claude's input box.
 * Returns empty string when the box is empty (trailing NBSP counts as empty).
 */
export function inputDraft(text: string): string {
  const allLines = text.split('\n');
  const nonEmpty = allLines.filter((l) => l.trim().length > 0);
  const lines = nonEmpty.slice(-15);

  const rule = (l: string) => /^─{20,}/.test(l) && /─\s*$/.test(l);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Find the input box line: starts with ❯ followed by space or end, not a numbered option
    if (!/^❯(\s|$)/.test(line) || /^❯\s\d+\.\s/.test(line)) continue;
    // Must have rules above and below
    if (i === 0 || !rule(lines[i - 1]) || !rule(lines[i + 1] ?? '')) continue;

    // Found the input box line. Extract text after ❯ and optional NBSP/space
    const draft = line.replace(/^❯[ \s]?/, '');
    return draft;
  }

  return '';
}
