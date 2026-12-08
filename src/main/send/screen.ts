export type ScreenState = 'input' | 'busy' | 'menu' | 'trust' | 'permission' | 'unknown';

const HELD = 'Held message from another session';
/** The question line of every permission prompt captured (Bash, Edit, Create, Fetch, MCP): "Do you want to ...?". */
const PERMISSION_CUE = /^\s*(Do you want to |Allow )/;
const NUMBERED = /^\s*(❯\s*)?1\.\s/;
const CURSOR = /^\s*❯\s/;
/** A question prompt's title line above its question: a tab bar (☐ Color, ← ☒ Size ✔ Submit →) or a single question's "Ask · Season". */
export const QUESTION_TITLE = /^\s*([☐☒✔←]|Ask · )/;

/**
 * Classifies the current Claude screen state from tmux/herdr capture output.
 * Matches on the last 15 non-empty lines only.
 */
export function classifyScreen(text: string): ScreenState {
  if (!text.trim()) return 'unknown';

  const allLines = text.split('\n');
  const nonEmpty = allLines.filter((l) => l.trim().length > 0);
  const lines = nonEmpty.slice(-15);

  if (inputBox(text)) {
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

  // A numbered prompt is a permission prompt only when its own block (from the rule above it) asks for permission;
  // a question prompt (its title line, `QUESTION_TITLE`, however far up), a held message or a picker the user
  // opened (/model, /resume) is a menu.
  if (lines.some((l) => /^\s*❯\s\d+\.\s/.test(l))) {
    const { prompt } = block(text.split('\n'), NUMBERED);
    const question = prompt.some((l) => QUESTION_TITLE.test(l) || l.includes(HELD));
    if (!question && prompt.some((l) => PERMISSION_CUE.test(l))) return 'permission';
  }

  // Other menus (question prompts, held message, etc.)
  // Look for menu markers: numbered options, navigation hints, or "Held message"
  const hasMenuMarkers =
    content.includes('Enter to select · ↑/↓ to navigate') ||
    content.includes('☐') ||
    content.includes(HELD) ||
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

/** Trust and held-message prompts have no numbers: they take arrow keys. A held message earlier on screen doesn't count. */
export const unnumbered = (state: ScreenState, screen: string): boolean =>
  state === 'trust' || (state === 'menu' && block(screen.split('\n'), CURSOR).prompt.some((l) => l.includes(HELD)));

/**
 * The menu at the bottom of the screen, from the rule above it: `prompt` is its lines above the first
 * option, `menu` all of it. Earlier output (numbered lists, the user's own ❯ line) is left out.
 */
export function menuOf(screen: string, state: ScreenState = classifyScreen(screen)): { prompt: string[]; menu: string } {
  const { prompt, menu } = block(screen.split('\n'), unnumbered(state, screen) ? CURSOR : NUMBERED);
  return { prompt, menu: menu ?? screen };
}

/** The block from the rule above the last line matching `first` (the first option); `options` is that line on. */
function block(lines: string[], first: RegExp): { prompt: string[]; menu: string | null; options: string[] } {
  let opt = lines.length - 1;
  while (opt >= 0 && !first.test(lines[opt])) opt--;
  if (opt < 0) return { prompt: [], menu: null, options: [] };
  let top = opt;
  while (top > 0 && !/^─{20,}/.test(lines[top])) top--;
  const from = /^─{20,}/.test(lines[top]) ? top + 1 : top;
  return { prompt: lines.slice(from, opt), menu: lines.slice(top).join('\n'), options: lines.slice(opt) };
}

/**
 * Extracts the option labels from the menu of a menu, trust, or permission screen (the `menuOf` block, from its first option).
 * Returns empty array for non-menu screens.
 */
export function promptOptions(text: string): string[] {
  const state = classifyScreen(text);
  if (state !== 'menu' && state !== 'trust' && state !== 'permission') return [];
  const arrows = unnumbered(state, text);
  // The menu's lines from its first option on: a numbered list in the prompt above (a held message's body) isn't one.
  const lines = block(text.split('\n'), arrows ? CURSOR : NUMBERED).options.filter((l) => l.trim().length > 0);
  const options: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Numbered options: "❯ 1. Yes" or "  2. No" or "1. Yes"
    const numbered = line.match(/^\s*❯?\s*\d+\.\s+(.+)$/);
    if (numbered) options.push(numbered[1].trim());
    // Trust/held message options: "❯ No, exit", then "  Yes, I trust this folder" on the next line
    else if (arrows && CURSOR.test(line)) options.push(line.replace(CURSOR, '').trim());
    else if (arrows && i > 0 && CURSOR.test(lines[i - 1]) && /^\s{2,}\S/.test(line)) options.push(line.trim());
  }
  return options;
}

/**
 * The prompt above a menu's options (`menuOf`): its question (the last line ending in "?", else the first line) and
 * the other lines (the command, file or message it is about) as context. Empty for a screen with no prompt.
 */
export function promptText(text: string): { question: string; context: string } {
  const state = classifyScreen(text);
  if (state !== 'menu' && state !== 'trust' && state !== 'permission') return { question: '', context: '' };
  const lines = menuOf(text, state)
    .prompt.map((l) => l.trim())
    .filter((l) => l && !/^╌+$/.test(l) && !l.startsWith('Tip:'));
  let q = lines.map((l) => l.endsWith('?')).lastIndexOf(true);
  if (q < 0) q = 0;
  return { question: lines[q] ?? '', context: lines.filter((_, i) => i !== q).join('\n') };
}

/**
 * Returns the text currently in Claude's input box, every line of it.
 * Returns empty string when the box is empty (trailing NBSP counts as empty).
 */
export function inputDraft(text: string): string {
  const box = inputBox(text);
  if (!box) return '';
  const [first, ...rest] = box;
  return [first.replace(/^❯[ \s]?/, ''), ...rest.map((l) => l.replace(/^ {0,2}/, ''))].join('\n');
}

/**
 * The lines of Claude's input box: a line starting with ❯ (not a numbered option like "❯ 1. ") with a
 * rule right above it, then any lines of a multi-line draft, then a rule, all near the bottom of the screen.
 */
function inputBox(text: string): string[] | null {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  const rule = (l: string) => /^─{20,}/.test(l) && /─\s*$/.test(l);
  const bottom = Math.max(1, lines.length - 15); // the box's closing rule is in the last 15 lines
  for (let end = lines.length - 1; end >= bottom; end--) {
    if (!rule(lines[end])) continue;
    let i = end - 1;
    while (i > 0 && !rule(lines[i]) && !/^❯(\s|$)/.test(lines[i])) i--;
    if (i > 0 && /^❯(\s|$)/.test(lines[i]) && !/^❯\s\d+\.\s/.test(lines[i]) && rule(lines[i - 1])) return lines.slice(i, end);
  }
  return null;
}
