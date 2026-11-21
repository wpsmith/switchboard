// The New session form's Settings choices (spec 6.10): which ~/.claude file names it offers, and the remembered one.
import { describe, expect, test } from 'vitest';
import { chosenSettings, settingsFileNames } from '../../../src/main/launch/settings-files';

describe('settingsFileNames', () => {
  test('keeps settings*.json variants, sorted, and leaves out settings.json, settings.local.json and backups', () => {
    const names = [
      'settings.og.json', 'settings.json', 'settings.local.json', 'settings.litellm.json', 'settings.bedrock.json',
      'settings.json.bak', 'settings.bedrock.json.bak', 'settings.json.switchboard-backup-2026-11-20.json',
      'settings.jsonc', 'projects', 'CLAUDE.md', 'keybindings.json', 'Settings.upper.json'
    ];
    expect(settingsFileNames(names)).toEqual(['settings.bedrock.json', 'settings.litellm.json', 'settings.og.json']);
  });

  test('no variants: nothing besides the default', () => {
    expect(settingsFileNames(['settings.json', 'settings.local.json'])).toEqual([]);
  });
});

describe('chosenSettings', () => {
  const files = ['/c/.claude/settings.bedrock.json', '/c/.claude/settings.og.json'];

  test('nothing remembered: the default, no note', () => {
    expect(chosenSettings(undefined, files)).toEqual({ file: '' });
    expect(chosenSettings('', files)).toEqual({ file: '' });
  });

  test('a remembered file that is still there is kept', () => {
    expect(chosenSettings('/c/.claude/settings.og.json', files)).toEqual({ file: '/c/.claude/settings.og.json' });
  });

  test('a remembered file that is gone falls back to the default, with a note', () => {
    expect(chosenSettings('/c/.claude/settings.litellm.json', files)).toEqual({
      file: '',
      note: 'settings.litellm.json is no longer in ~/.claude, so this uses settings.json.'
    });
  });
});
