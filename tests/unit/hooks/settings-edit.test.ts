import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync, chmodSync, statSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { planHookEdit, planHookRemove, applyHookEdit } from '../../../src/main/hooks/settings-edit.js';
import { stableId } from '../../../src/main/claude-settings/write.js';

describe('planHookEdit with real nested shape', () => {
  const fixtureContent = readFileSync(
    new URL('../../fixtures/settings-hooks.json', import.meta.url),
    'utf-8'
  );
  const hookCmd = '/usr/local/bin/switchboard-hook';

  it('adds switchboard-hook entries in groups of their own, and leaves every other hook (a notify script too) for Settings to offer', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    const original = JSON.parse(fixtureContent);

    expect(result.removed).toBe(0);
    expect(result.added).toBe(2);

    const parsed = JSON.parse(result.after);

    // Stop keeps the notify script's group and gains one with the switchboard-hook
    expect(parsed.hooks.Stop).toHaveLength(2);
    expect(parsed.hooks.Stop[0]).toEqual(original.hooks.Stop[0]);
    expect(parsed.hooks.Stop[1]).toEqual({
      hooks: [{
        type: 'command',
        command: `${hookCmd} stop`,
        timeout: 5
      }]
    });

    expect(parsed.hooks.Notification).toHaveLength(2);
    expect(parsed.hooks.Notification[1]).toEqual({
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

  it('leaves a group with a notify script and another hook as it is', () => {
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

    expect(result.removed).toBe(0);
    expect(result.added).toBe(2);
    expect(parsed.hooks.Stop[0]).toEqual(JSON.parse(mixedContent).hooks.Stop[0]);
    expect(parsed.hooks.Stop[1].hooks[0].command).toBe(`${hookCmd} stop`);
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

  it('includes a diff of what it adds', () => {
    const result = planHookEdit(fixtureContent, hookCmd);
    expect(result.diff).toBeTruthy();
    expect(result.diff).not.toContain('notify');
    expect(result.diff).toContain('switchboard-hook');
  });
});

describe('applyHookEdit', () => {
  it('writes through writeSettingsFile: a 0600 backup of the original bytes in the data folder, none beside the file', async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'settings-edit-test-')));
    const settingsPath = join(tmpDir, 'settings.json');
    const backupsDir = join(tmpDir, 'data', 'backups');
    const originalContent = readFileSync(
      new URL('../../fixtures/settings-hooks.json', import.meta.url),
      'utf-8'
    );
    writeFileSync(settingsPath, originalContent, { mode: 0o644 });
    chmodSync(settingsPath, 0o644);

    const now = new Date('2026-11-19T09:18:00.000Z');
    const hookCmd = '/usr/local/bin/switchboard-hook';

    const result = await applyHookEdit(settingsPath, hookCmd, { backupsDir, now });

    expect(result.backupPath).toBe(
      join(backupsDir, 'claude-user', stableId(settingsPath), 'settings.json.2026-11-19T09-18-00.000Z.bak')
    );
    expect(statSync(result.backupPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(result.backupPath, 'utf-8')).toBe(originalContent);
    expect(readdirSync(tmpDir).sort()).toEqual(['data', 'settings.json']);

    const updatedContent = readFileSync(settingsPath, 'utf-8');
    expect(updatedContent).toBe(planHookEdit(originalContent, hookCmd).after);
    expect(statSync(settingsPath).mode & 0o777).toBe(0o644); // never loosened or tightened

    rmSync(tmpDir, { recursive: true });
  });

  it('a file that is not strict JSON throws, with nothing written or backed up', async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'settings-edit-test-')));
    const settingsPath = join(tmpDir, 'settings.json');
    writeFileSync(settingsPath, '{"a":1,}'); // a trailing comma: not strict JSON, so planning throws first
    await expect(applyHookEdit(settingsPath, '/usr/local/bin/switchboard-hook', { backupsDir: join(tmpDir, 'b'), now: new Date() })).rejects.toThrow();
    expect(readFileSync(settingsPath, 'utf-8')).toBe('{"a":1,}');
    expect(readdirSync(tmpDir)).toEqual(['settings.json']);
    rmSync(tmpDir, { recursive: true });
  });
});

describe('planHookEdit recognises any Switchboard entry by switchboard-hook.js (final review I9)', () => {
  const OLD = 'ELECTRON_RUN_AS_NODE=1 "/Users/me/dist/mac-arm64/Switchboard.app/Contents/MacOS/Switchboard" "/Users/me/dist/mac-arm64/Switchboard.app/Contents/Resources/app.asar.unpacked/out/hook/switchboard-hook.js"';
  const NEW = 'ELECTRON_RUN_AS_NODE=1 "/Applications/Switchboard.app/Contents/MacOS/Switchboard" "/Applications/Switchboard.app/Contents/Resources/app.asar.unpacked/out/hook/switchboard-hook.js"';
  const settings = (stop: object[], notification: object[]) =>
    JSON.stringify({ hooks: { Stop: [{ hooks: stop }], Notification: [{ hooks: notification }] } }, null, 2);

  it('replaces a stale entry in place, keeps its timeout, and flags the plan as an update', () => {
    const before = settings(
      [{ type: 'command', command: 'other-hook', timeout: 5 }, { type: 'command', command: `${OLD} stop`, timeout: 7 }],
      [{ type: 'command', command: `${OLD} notification`, timeout: 5 }]
    );
    const r = planHookEdit(before, NEW);
    const parsed = JSON.parse(r.after);
    expect(parsed.hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: 'other-hook', timeout: 5 }, { type: 'command', command: `${NEW} stop`, timeout: 7 }] }]);
    expect(parsed.hooks.Notification).toEqual([{ hooks: [{ type: 'command', command: `${NEW} notification`, timeout: 5 }] }]);
    expect(r.update).toBe(true);
    expect(r.removed + r.added).toBeGreaterThan(0);
    expect(r.diff).toContain(`- `);
    expect(r.diff).toContain('/Users/me/dist/');
    expect(r.diff).toContain('/Applications/');
  });

  it('never duplicates: extra Switchboard entries in other groups go, one current entry stays', () => {
    const before = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: `${OLD} stop`, timeout: 5 }] },
          { hooks: [{ type: 'command', command: `${NEW} stop`, timeout: 5 }] }
        ],
        Notification: [{ hooks: [{ type: 'command', command: `${NEW} notification`, timeout: 5 }, { type: 'command', command: `${NEW} notification`, timeout: 5 }] }]
      }
    }, null, 2);
    const parsed = JSON.parse(planHookEdit(before, NEW).after);
    const commands = (groups: { hooks: { command: string }[] }[]) => groups.flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands(parsed.hooks.Stop)).toEqual([`${NEW} stop`]);
    expect(commands(parsed.hooks.Notification)).toEqual([`${NEW} notification`]);
  });

  it('needs nothing, and is no update, when the only entries are the current command', () => {
    const before = settings([{ type: 'command', command: `${NEW} stop`, timeout: 5 }], [{ type: 'command', command: `${NEW} notification`, timeout: 5 }]);
    const r = planHookEdit(before, NEW);
    expect(r).toMatchObject({ removed: 0, added: 0, update: false, after: before + '\n' });
  });

  it('adding the hook beside a notify script is no update', () => {
    const r = planHookEdit(settings([{ type: 'command', command: 'bash "$HOME/.claude/hooks/notify.sh" stop', timeout: 10 }], []), NEW);
    expect(r.update).toBe(false);
  });

  it('leaves hooks with no command (prompt hooks) alone instead of throwing', () => {
    const before = settings([{ type: 'prompt', prompt: 'Check the work' }, { type: 'command', command: `${NEW} stop`, timeout: 5 }], [{ type: 'command', command: `${NEW} notification`, timeout: 5 }]);
    const r = planHookEdit(before, NEW);
    expect(r).toMatchObject({ removed: 0, added: 0 });
    expect(JSON.parse(r.after).hooks.Stop[0].hooks[0]).toEqual({ type: 'prompt', prompt: 'Check the work' });
  });

  it('adds hooks when there is no hooks key', () => {
    const noHooksContent = JSON.stringify({
      some: 'setting',
      other: 'value'
    }, null, 2);

    const result = planHookEdit(noHooksContent, NEW);
    const parsed = JSON.parse(result.after);

    expect(result.removed).toBe(0);
    expect(result.added).toBe(2);

    expect(parsed.hooks.Stop).toBeDefined();
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Stop[0]).toEqual({
      hooks: [{
        type: 'command',
        command: `${NEW} stop`,
        timeout: 5
      }]
    });

    expect(parsed.hooks.Notification).toBeDefined();
    expect(parsed.hooks.Notification).toHaveLength(1);
    expect(parsed.hooks.Notification[0]).toEqual({
      hooks: [{
        type: 'command',
        command: `${NEW} notification`,
        timeout: 5
      }]
    });

    expect(parsed.some).toBe('setting');
    expect(parsed.other).toBe('value');
  });

  it('adds hooks when hooks key exists but has no Stop or Notification', () => {
    const partialHooksContent = JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: 'some-hook', timeout: 5 }] }
        ]
      }
    }, null, 2);

    const result = planHookEdit(partialHooksContent, NEW);
    const parsed = JSON.parse(result.after);

    expect(result.removed).toBe(0);
    expect(result.added).toBe(2);

    expect(parsed.hooks.Stop).toBeDefined();
    expect(parsed.hooks.Stop).toHaveLength(1);
    expect(parsed.hooks.Notification).toBeDefined();
    expect(parsed.hooks.Notification).toHaveLength(1);

    expect(parsed.hooks.SessionStart).toEqual([
      { hooks: [{ type: 'command', command: 'some-hook', timeout: 5 }] }
    ]);
  });
});

// Settings → Claude Code hook → Remove the hook: only the entries that run switchboard-hook.js go, in any event.
describe('planHookRemove', () => {
  const FIXTURE = readFileSync(new URL('../../fixtures/settings-hooks.json', import.meta.url), 'utf-8');
  const CMD = 'ELECTRON_RUN_AS_NODE=1 "/App/Switchboard" "/App/out/hook/switchboard-hook.js"';
  const pretty = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

  it('undoes an install byte for byte: every other hook, and the rest of the file, stay as they were', () => {
    const before = pretty(JSON.parse(FIXTURE)); // the installer writes 2-space JSON
    const installed = planHookEdit(before, CMD).after;
    const r = planHookRemove(installed);
    expect(r.removed).toBe(2);
    expect(r.after).toBe(before);
    expect(r.diff).toContain('- ');
    expect(r.diff).toContain('switchboard-hook');
  });

  it('takes the hooks key out again when the install made it', () => {
    const r = planHookRemove(planHookEdit('{\n  "model": "opus"\n}\n', CMD).after);
    expect(r.after).toBe('{\n  "model": "opus"\n}\n');
  });

  it('keeps another hook that shares a group with it, matcher and all', () => {
    const text = pretty({ hooks: { Stop: [{ matcher: 'x', hooks: [{ type: 'command', command: 'mine' }, { type: 'command', command: `${CMD} stop` }] }] } });
    expect(JSON.parse(planHookRemove(text).after)).toEqual({ hooks: { Stop: [{ matcher: 'x', hooks: [{ type: 'command', command: 'mine' }] }] } });
  });

  it('takes every copy, from any event and any app path, and leaves events it took nothing from', () => {
    const text = pretty({
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: `${CMD} stop` }] }, { hooks: [{ type: 'command', command: '"/old/out/hook/switchboard-hook.js" stop' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: '/old/switchboard-hook.js session' }] }],
        PreToolUse: [],
        Notification: [{ hooks: [{ type: 'prompt', prompt: 'no command' }] }]
      }
    });
    const r = planHookRemove(text);
    expect(r.removed).toBe(3);
    expect(JSON.parse(r.after)).toEqual({ hooks: { PreToolUse: [], Notification: [{ hooks: [{ type: 'prompt', prompt: 'no command' }] }] } });
  });

  it('with no hooks key, empty hooks, or none of its own, changes nothing', () => {
    for (const text of ['{"model":"opus"}', '{\n  "hooks": {}\n}\n', '{"hooks":{"Stop":[]}}', FIXTURE]) {
      expect(planHookRemove(text)).toEqual({ after: text, removed: 0, diff: '' });
    }
  });

  it('throws on a file that is not JSON (comments), as the install does', () => {
    expect(() => planHookRemove('{\n  // mine\n  "hooks": {}\n}')).toThrow();
  });
});
