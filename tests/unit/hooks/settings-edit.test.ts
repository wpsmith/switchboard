import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { planHookEdit, applyHookEdit } from '../../../src/main/hooks/settings-edit.js';

describe('planHookEdit', () => {
  const fixtureContent = readFileSync(
    new URL('../../fixtures/settings-hooks.json', import.meta.url),
    'utf-8'
  );
  const hookCmd = '/usr/local/bin/switchboard-hook';

  it('removes notify.sh entries and adds switchboard-hook entries', () => {
    const result = planHookEdit(fixtureContent, hookCmd);

    expect(result.removed).toBe(2);
    expect(result.added).toBe(2);

    const parsed = JSON.parse(result.after);
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Stop[0]).toEqual({
      command: `${hookCmd} stop`,
      timeout: 5
    });

    expect(parsed.hooks.Notification).toHaveLength(1);
    expect(parsed.hooks.Notification[0]).toEqual({
      command: `${hookCmd} notification`,
      timeout: 5
    });
  });

  it('leaves SessionStart herdr entry unchanged', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    const parsed = JSON.parse(result.after);

    const herdrEntry = parsed.hooks.SessionStart.find((h: any) =>
      h.command.includes('herdr-agent-state.sh')
    );
    expect(herdrEntry).toEqual({
      command: "bash '/Users/someone/.claude/hooks/herdr-agent-state.sh' session",
      timeout: 5
    });
  });

  it('leaves other SessionStart entries unchanged', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    const parsed = JSON.parse(result.after);

    expect(parsed.hooks.SessionStart).toHaveLength(4);
    const ghEntry = parsed.hooks.SessionStart.find((h: any) => h.command === 'gh-axi');
    expect(ghEntry).toBeDefined();
    const chromeEntry = parsed.hooks.SessionStart.find((h: any) =>
      h.command === 'chrome-devtools-axi'
    );
    expect(chromeEntry).toBeDefined();
    const lavishEntry = parsed.hooks.SessionStart.find((h: any) =>
      h.command === 'lavish-axi'
    );
    expect(lavishEntry).toBeDefined();
  });

  it('is idempotent when run a second time', () => {
    const first = planHookEdit(fixtureContent, hookCmd);
    const second = planHookEdit(first.after, hookCmd);

    expect(second.removed).toBe(0);
    expect(second.added).toBe(0);
    expect(second.after).toBe(first.after);
  });

  it('includes a diff', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    expect(result.diff).toBeTruthy();
    expect(result.diff).toContain('notify.sh');
    expect(result.diff).toContain('switchboard-hook');
  });
});

describe('applyHookEdit', () => {
  it('writes a timestamped backup with original bytes', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'settings-edit-test-'));
    const settingsPath = join(tmpDir, 'settings.json');
    const originalContent = readFileSync(
      new URL('../../fixtures/settings-hooks.json', import.meta.url),
      'utf-8'
    );
    writeFileSync(settingsPath, originalContent, 'utf-8');

    const now = new Date('2026-11-19T09:18:00.000Z');
    const hookCmd = '/usr/local/bin/switchboard-hook';

    const result = applyHookEdit(settingsPath, hookCmd, now);

    expect(result.backupPath).toBe(
      `${settingsPath}.switchboard-backup-20261119T091800`
    );

    const backupContent = readFileSync(result.backupPath, 'utf-8');
    expect(backupContent).toBe(originalContent);

    const updatedContent = readFileSync(settingsPath, 'utf-8');
    const parsed = JSON.parse(updatedContent);
    expect(parsed.hooks.Stop[0].command).toContain('switchboard-hook');

    rmSync(tmpDir, { recursive: true });
  });
});
