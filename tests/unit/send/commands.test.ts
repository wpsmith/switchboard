import { describe, expect, test } from 'vitest';
import { tmuxPasteSteps, herdrPromptArgv } from '../../../src/main/send/commands';
import fs from 'node:fs';
import path from 'node:path';

describe('tmuxPasteSteps', () => {
  test('builds three-step paste sequence', () => {
    expect(tmuxPasteSteps('%4', 'line1\nline2')).toEqual([
      { argv: ['tmux', 'load-buffer', '-b', 'switchboard', '-'], input: 'line1\nline2' },
      { argv: ['tmux', 'paste-buffer', '-p', '-d', '-b', 'switchboard', '-t', '%4'] },
      { argv: ['tmux', 'send-keys', '-t', '%4', 'Enter'] }
    ]);
  });
});

describe('herdrPromptArgv', () => {
  test('builds herdr prompt command with text as single argv element', () => {
    expect(herdrPromptArgv('%5', "fix it's bug")).toEqual([
      'herdr', 'agent', 'prompt', '%5', "fix it's bug"
    ]);
  });

  test('matches herdr help syntax', () => {
    // Read the herdr help fixture to verify syntax matches
    const helpPath = path.join(__dirname, '../../fixtures/herdr-help.txt');
    const helpText = fs.readFileSync(helpPath, 'utf-8');

    // Verify that the help text documents "herdr agent prompt <TARGET> <TEXT>"
    expect(helpText).toContain('Usage: herdr agent prompt <TARGET> <TEXT>');

    // Verify our implementation matches: herdr agent prompt <pane> <text>
    const result = herdrPromptArgv('w5:p1', 'test prompt');
    expect(result).toEqual(['herdr', 'agent', 'prompt', 'w5:p1', 'test prompt']);
    expect(result.length).toBe(5); // herdr, agent, prompt, target, text
  });
});
