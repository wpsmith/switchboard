/**
 * Command builders for sending prompts and text to Claude sessions.
 */

/**
 * Step in a multi-command sequence.
 * If input is present, it's sent to the command's stdin.
 */
export interface CommandStep {
  argv: string[];
  input?: string;
}

/**
 * Builds three-step tmux paste sequence for sending multi-line text.
 *
 * 1. Load text into named buffer (switchboard) via stdin
 * 2. Paste buffer to target pane (-p for bracketed paste, -d to delete buffer)
 * 3. Send Enter key
 */
export function tmuxPasteSteps(pane: string, text: string): CommandStep[] {
  return [
    {
      argv: ['tmux', 'load-buffer', '-b', 'switchboard', '-'],
      input: text
    },
    {
      argv: ['tmux', 'paste-buffer', '-p', '-d', '-b', 'switchboard', '-t', pane]
    },
    {
      argv: ['tmux', 'send-keys', '-t', pane, 'Enter']
    }
  ];
}

/**
 * Builds herdr prompt command argv.
 *
 * Syntax: herdr agent prompt <TARGET> <TEXT>
 * where TEXT is a single argv element (herdr sends Enter itself).
 */
export function herdrPromptArgv(pane: string, text: string): string[] {
  return ['herdr', 'agent', 'prompt', pane, text];
}
