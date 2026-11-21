import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyScreen, canType, promptOptions, inputDraft, promptText } from '../../../src/main/send/screen.js';

const fixturesDir = join(__dirname, '../../../tests/fixtures/screens');

function readFixture(name: string): string {
  return readFileSync(join(fixturesDir, `${name}.txt`), 'utf-8');
}

describe('screen classifier', () => {
  describe('classifyScreen', () => {
    it('classifies idle screen as input', () => {
      const screen = readFixture('idle');
      expect(classifyScreen(screen)).toBe('input');
    });

    it('classifies busy screen as busy', () => {
      const screen = readFixture('busy');
      expect(classifyScreen(screen)).toBe('busy');
    });

    it('classifies ask-menu screen as menu', () => {
      const screen = readFixture('ask-menu');
      expect(classifyScreen(screen)).toBe('menu');
    });

    it('classifies trust screen as trust', () => {
      const screen = readFixture('trust');
      expect(classifyScreen(screen)).toBe('trust');
    });

    it('classifies permission screen as permission', () => {
      const screen = readFixture('permission');
      expect(classifyScreen(screen)).toBe('permission');
    });

    it('classifies shell screen as unknown', () => {
      const screen = readFixture('shell');
      expect(classifyScreen(screen)).toBe('unknown');
    });

    it('classifies held-message screen as menu', () => {
      const screen = readFixture('held-message');
      expect(classifyScreen(screen)).toBe('menu');
    });

    it('classifies empty string as unknown', () => {
      expect(classifyScreen('')).toBe('unknown');
    });
  });

  describe('canType', () => {
    it('returns true for input state', () => {
      expect(canType('input')).toBe(true);
    });

    it('returns true for busy state', () => {
      expect(canType('busy')).toBe(true);
    });

    it('returns false for menu state', () => {
      expect(canType('menu')).toBe(false);
    });

    it('returns false for trust state', () => {
      expect(canType('trust')).toBe(false);
    });

    it('returns false for permission state', () => {
      expect(canType('permission')).toBe(false);
    });

    it('returns false for unknown state', () => {
      expect(canType('unknown')).toBe(false);
    });
  });

  describe('promptOptions', () => {
    it('extracts options from trust screen', () => {
      const screen = readFixture('trust');
      const options = promptOptions(screen);
      expect(options).toEqual(['No, exit', 'Yes, I trust this folder']);
    });

    it('extracts options from permission screen', () => {
      const screen = readFixture('permission');
      const options = promptOptions(screen);
      expect(options).toEqual([
        'Yes',
        'Yes, and always allow access to /private/tmp/pa-fx-perm from this project',
        'Yes, and switch to auto mode · auto mode handles these prompts for you',
        'No',
      ]);
    });

    it('extracts options from ask-menu screen', () => {
      const screen = readFixture('ask-menu');
      const options = promptOptions(screen);
      expect(options).toEqual([
        'Red',
        'Green',
        'Blue',
        'Type something.',
        'Chat about this',
      ]);
    });

    it('returns empty array for input screen', () => {
      const screen = readFixture('idle');
      expect(promptOptions(screen)).toEqual([]);
    });
  });
});

describe('inputDraft', () => {
  it('returns empty string when input box is empty', () => {
    const screen = readFixture('idle');
    expect(inputDraft(screen)).toBe('');
  });

  it('returns text when input box has draft', () => {
    const screen = readFixture('idle-draft');
    expect(inputDraft(screen)).toBe('half typed');
  });

  it('returns empty string for busy screen with no draft', () => {
    const screen = readFixture('busy');
    expect(inputDraft(screen)).toBe('');
  });

  // A pasted multi-line reply stays in the box as several lines (findings: "the input box kept the text
  // as typed"). Synthesized from idle.txt/busy.txt: the box line becomes the draft, later lines indented.
  const multiline = (name: string) => {
    const lines = readFixture(name).split('\n');
    const i = lines.findIndex((l, j) => l.startsWith('❯') && lines[j - 1]?.startsWith('─'));
    lines.splice(i, 1, '❯\u00a0line one', '  line two 🚀');
    return lines.join('\n');
  };

  it('a multi-line draft is still the input box, and inputDraft returns every line', () => {
    expect(classifyScreen(multiline('idle'))).toBe('input');
    expect(classifyScreen(multiline('busy'))).toBe('busy');
    expect(inputDraft(multiline('idle'))).toBe('line one\nline two 🚀');
  });
});

// Final review Important 7: every permission prompt, not just "Do you want to proceed?". permission-edit.txt and
// permission-fetch.txt are permission.txt (captured from Claude Code 2.1.329) with the Edit and Fetch prompts' body,
// question and options put in its frame; no edit or fetch prompt has been captured yet.
describe('other permission prompts', () => {
  it.each(['permission-edit', 'permission-fetch'])('classifies %s as permission', (name) => {
    expect(classifyScreen(readFixture(name))).toBe('permission');
  });

  it('still classifies question prompts and held messages as menu', () => {
    expect(classifyScreen(readFixture('ask-menu'))).toBe('menu');
    expect(classifyScreen(readFixture('held-message'))).toBe('menu');
  });

  it('keeps a multi-question prompt on its submit tab a menu, and a ☐ in output above a permission prompt does not hide it', () => {
    const rule = '─'.repeat(80);
    const submit = [rule, '←  ☒ Color  ☒ Animal  ✔ Submit  →', 'Review your answers', '❯ 1. Submit answers', '  2. Cancel', rule].join('\n');
    expect(classifyScreen(submit)).toBe('menu');
    const perm = readFixture('permission-edit').replace(' Edit file', ' Edit file ☐ todo');
    expect(classifyScreen(perm)).toBe('permission');
  });

  it('extracts the edit prompt options', () => {
    expect(promptOptions(readFixture('permission-edit'))).toEqual([
      'Yes',
      'Yes, allow all edits during this session (shift+tab)',
      'No, and tell Claude what to do differently (esc)'
    ]);
  });
});

describe('promptText', () => {
  it('gives the Bash prompt question and the command as context', () => {
    expect(promptText(readFixture('permission'))).toEqual({
      question: 'Do you want to proceed?',
      context: 'Bash command\nCreate empty file x\ntouch x'
    });
  });

  it('gives the edit prompt question and the file and diff as context', () => {
    expect(promptText(readFixture('permission-edit'))).toEqual({
      question: 'Do you want to make this edit to notes.txt?',
      context: 'Edit file\nnotes.txt\n1 -pa-fx notes\n1 +pa-fx notes v2'
    });
  });

  it('uses the first line as the question when no line asks one (held message)', () => {
    const p = promptText(readFixture('held-message'));
    expect(p.question).toBe('Held message from another session');
    expect(p.context).toContain('hello from pa-fx-perm, please reply with the word ack');
  });

  it('is empty for a screen with no prompt', () => {
    expect(promptText(readFixture('idle'))).toEqual({ question: '', context: '' });
  });
});
