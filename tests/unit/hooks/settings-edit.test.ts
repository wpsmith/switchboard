import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { planHookEdit, applyHookEdit } from '../../../src/main/hooks/settings-edit.js';

describe('planHookEdit with real nested shape', () => {
  const fixtureContent = readFileSync(
    new URL('../../fixtures/settings-hooks.json', import.meta.url),
    'utf-8'
  );
  const hookCmd = '/usr/local/bin/switchboard-hook';

  it('removes notify.sh entries and adds switchboard-hook entries in nested groups', () => {
    const result = planHookEdit(fixtureContent, hookCmd);

    expect(result.removed).toBe(2);
    expect(result.added).toBe(2);

    const parsed = JSON.parse(result.after);

    // Stop should have one group with the switchboard-hook
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Stop[0]).toEqual({
      hooks: [{
        type: 'command',
        command: `${hookCmd} stop`,
        timeout: 5
      }]
    });

    // Notification should have one group with the switchboard-hook
    expect(parsed.hooks.Notification).toHaveLength(1);
    expect(parsed.hooks.Notification[0]).toEqual({
      hooks: [{
        type: 'command',
        command: `${hookCmd} notification`,
        timeout: 5
      }]
    });
  });

  it('leaves all SessionStart entries unchanged (deep equal)', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    const original = JSON.parse(fixtureContent);
    const parsed = JSON.parse(result.after);

    expect(parsed.hooks.SessionStart).toEqual(original.hooks.SessionStart);
  });

  it('leaves statusLine unchanged (deep equal)', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    const original = JSON.parse(fixtureContent);
    const parsed = JSON.parse(result.after);

    expect(parsed.statusLine).toEqual(original.statusLine);
  });

  it('preserves non-notify.sh hooks in a Stop group that also contains notify.sh', () => {
    const mixedContent = JSON.stringify({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'bash "$HOME/.claude/hooks/notify.sh" stop', timeout: 10 },
              { type: 'command', command: 'other-hook', timeout: 5 }
            ]
          }
        ],
        Notification: [
          { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/notify.sh" notification', timeout: 10 }] }
        ]
      }
    }, null, 2);

    const result = planHookEdit(mixedContent, hookCmd);
    const parsed = JSON.parse(result.after);

    expect(result.removed).toBe(2);
    expect(result.added).toBe(2);

    // Stop should have one group with both other-hook and switchboard-hook
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Stop[0].hooks).toHaveLength(2);

    const otherHook = parsed.hooks.Stop[0].hooks.find((h: any) => h.command === 'other-hook');
    expect(otherHook).toBeDefined();

    const switchboardHook = parsed.hooks.Stop[0].hooks.find((h: any) => h.command.includes('switchboard-hook'));
    expect(switchboardHook).toBeDefined();
  });

  it('is idempotent when run a second time', () => {
    const first = planHookEdit(fixtureContent, hookCmd);
    const second = planHookEdit(first.after, hookCmd);

    expect(second.removed).toBe(0);
    expect(second.added).toBe(0);
    expect(second.after).toBe(first.after);
  });

  it('creates hooks.Stop if it does not exist', () => {
    const noStopContent = JSON.stringify({
      hooks: {
        Notification: [
          { hooks: [{ type: 'command', command: 'bash "$HOME/.claude/hooks/notify.sh" notification', timeout: 10 }] }
        ]
      }
    }, null, 2);

    const result = planHookEdit(noStopContent, hookCmd);
    const parsed = JSON.parse(result.after);

    expect(parsed.hooks.Stop).toBeDefined();
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Stop[0]).toEqual({
      hooks: [{
        type: 'command',
        command: `${hookCmd} stop`,
        timeout: 5
      }]
    });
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
    expect(parsed.hooks.Stop[0].hooks[0].command).toContain('switchboard-hook');

    rmSync(tmpDir, { recursive: true });
  });
});
