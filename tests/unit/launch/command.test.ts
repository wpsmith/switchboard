import { describe, expect, test } from 'vitest';
import os from 'node:os';
import { LAUNCH_FLAGS, launchArgv, launchCommandString, launchPreview, resumeCommandString } from '../../../src/main/launch/command';
import type { LaunchForm } from '../../../src/shared/types';

describe('LAUNCH_FLAGS', () => {
  test('has the expected flags in order', () => {
    expect(LAUNCH_FLAGS).toEqual(['--dangerously-skip-permissions', '--verbose', '--chrome']);
  });
});

describe('launchPreview', () => {
  test('formats local tmux as multi-line', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: '',
      where: 'tmux'
    };
    expect(launchPreview(local)).toBe("tmux new-session -d -s assistant-build -c ~/'Projects/personal/assistant' \\\n  claude --dangerously-skip-permissions --verbose --chrome");
  });

  test('includes prompt in multi-line format', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: "fix it's bug",
      where: 'tmux'
    };
    expect(launchPreview(local)).toBe("tmux new-session -d -s assistant-build -c ~/'Projects/personal/assistant' \\\n  claude --dangerously-skip-permissions --verbose --chrome 'fix it'\\''s bug'");
  });

  test('formats local herdr as multi-line with pane split then agent start', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: '',
      where: 'herdr'
    };
    expect(launchPreview(local)).toBe("pane=$(herdr pane split --direction right --cwd ~/'Projects/personal/assistant')   # new pane, prints its id\nherdr agent start assistant-build --kind claude --pane \"$pane\" -- --dangerously-skip-permissions --verbose --chrome");
  });

  test('includes prompt in herdr preview', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'cb_worker-v2',
      prompt: 'start building',
      where: 'herdr'
    };
    expect(launchPreview(local)).toBe("pane=$(herdr pane split --direction right --cwd ~/'Projects/personal/assistant')   # new pane, prints its id\nherdr agent start cb_worker-v2 --kind claude --pane \"$pane\" -- --dangerously-skip-permissions --verbose --chrome 'start building'");
  });
});

describe('launchCommandString', () => {
  test('formats local tmux as single line', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: '',
      where: 'tmux'
    };
    const expected = "tmux new-session -d -s assistant-build -c ~/'Projects/personal/assistant' claude --dangerously-skip-permissions --verbose --chrome";
    expect(launchCommandString(local)).toBe(expected);
  });

  test('wraps remote form in ssh command', () => {
    const remote: LaunchForm = {
      machine: 'cutlass',
      dir: '~/cutlass',
      name: 'cutlass',
      prompt: '',
      where: 'tmux'
    };
    expect(launchCommandString(remote)).toBe(`ssh cutlass "tmux new-session -d -s cutlass -c ~/'cutlass' claude --dangerously-skip-permissions --verbose --chrome"`);
  });
});

describe('launchArgv', () => {
  test('builds argv with expanded home directory', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: '',
      where: 'tmux'
    };
    expect(launchArgv(local)).toEqual([
      'tmux', 'new-session', '-d', '-s', 'assistant-build', '-c',
      `${os.homedir()}/Projects/personal/assistant`,
      'claude', '--dangerously-skip-permissions', '--verbose', '--chrome'
    ]);
  });

  test('includes prompt with quotes preserved', () => {
    const local: LaunchForm = {
      machine: 'local',
      dir: '~/Projects/personal/assistant',
      name: 'assistant-build',
      prompt: "fix it's bug",
      where: 'tmux'
    };
    expect(launchArgv(local)).toEqual([
      'tmux', 'new-session', '-d', '-s', 'assistant-build', '-c',
      `${os.homedir()}/Projects/personal/assistant`,
      'claude', '--dangerously-skip-permissions', '--verbose', '--chrome', "fix it's bug"
    ]);
  });
});

describe('resumeCommandString', () => {
  test('builds resume command with uuid', () => {
    expect(resumeCommandString('demo-agents-506', '~/Projects/agents/demo-agents', '30efa232-db81-49e5-85fe-8e0605e18b8c'))
      .toBe("tmux new-session -d -s demo-agents-506 -c ~/'Projects/agents/demo-agents' claude --dangerously-skip-permissions --verbose --chrome --resume 30efa232-db81-49e5-85fe-8e0605e18b8c");
  });
});

describe('a chosen settings file (--settings)', () => {
  const form: LaunchForm = { machine: 'local', dir: '~/p', name: 'p', prompt: 'go', where: 'tmux', settingsFile: '/Users/x/.claude/settings.bedrock.json' };
  const spaced = '/Volumes/My Disk/.claude/settings.og.json';

  test('tmux argv: after the flags, before the first message', () => {
    expect(launchArgv(form).slice(7)).toEqual(['claude', ...LAUNCH_FLAGS, '--settings', '/Users/x/.claude/settings.bedrock.json', 'go']);
  });

  test('a path with spaces stays one argv item, and is quoted in the preview', () => {
    expect(launchArgv({ ...form, settingsFile: spaced })).toContain(spaced);
    expect(launchPreview({ ...form, settingsFile: spaced })).toBe(
      "tmux new-session -d -s p -c ~/'p' \\\n  claude --dangerously-skip-permissions --verbose --chrome --settings '/Volumes/My Disk/.claude/settings.og.json' 'go'"
    );
  });

  test('herdr preview has it after --', () => {
    expect(launchPreview({ ...form, where: 'herdr', prompt: '', settingsFile: spaced }).split('\n')[1]).toBe(
      "herdr agent start p --kind claude --pane \"$pane\" -- --dangerously-skip-permissions --verbose --chrome --settings '/Volumes/My Disk/.claude/settings.og.json'"
    );
  });

  test('without one there is no flag', () => {
    const { settingsFile: _, ...plain } = form;
    expect(launchArgv(plain)).not.toContain('--settings');
    expect(launchPreview(plain)).not.toContain('--settings');
    expect(launchArgv({ ...form, settingsFile: '' })).not.toContain('--settings');
  });

  test('a remote machine never gets it: the path is on this Mac', () => {
    expect(launchArgv({ ...form, machine: 'cutlass' })).not.toContain('--settings');
    expect(launchPreview({ ...form, machine: 'cutlass' })).not.toContain('--settings');
  });
});
