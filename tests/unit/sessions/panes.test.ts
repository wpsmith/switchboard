import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  parseListPanes,
  parsePs,
  isDescendant,
  resolveTarget,
  type PaneRow,
} from '../../../src/main/sessions/panes.js';
import type { DiscoveredSession } from '../../../src/main/sessions/discover.js';
import type { MachineId } from '../../../src/shared/types.js';

const fixturesDir = join(__dirname, '../../fixtures');

describe('parseListPanes', () => {
  it('parses tmux list-panes output', () => {
    const output = readFileSync(join(fixturesDir, 'tmux-list-panes.txt'), 'utf-8');
    const panes = parseListPanes(output);

    expect(panes).toHaveLength(3);

    // Check pa-fx-perm pane
    const pane1 = panes.find(p => p.label === 'pa-fx-perm:1.1');
    expect(pane1).toBeDefined();
    expect(pane1!.paneId).toBe('%1');
    expect(pane1!.panePid).toBe(99053);
    expect(pane1!.command).toBe('2.1.329');

    // Check pa-fx-shell pane
    const pane2 = panes.find(p => p.label === 'pa-fx-shell:1.1');
    expect(pane2).toBeDefined();
    expect(pane2!.paneId).toBe('%2');
    expect(pane2!.panePid).toBe(99055);
    expect(pane2!.command).toBe('zsh');

    // Check pa-fx-tmux pane
    const pane3 = panes.find(p => p.label === 'pa-fx-tmux:1.1');
    expect(pane3).toBeDefined();
    expect(pane3!.paneId).toBe('%0');
    expect(pane3!.panePid).toBe(99051);
    expect(pane3!.command).toBe('2.1.329');
  });

  it('handles empty output', () => {
    const panes = parseListPanes('');
    expect(panes).toHaveLength(0);
  });
});

describe('parsePs', () => {
  it('parses ps output into pid -> ppid map', () => {
    const output = readFileSync(join(fixturesDir, 'ps.txt'), 'utf-8');
    const tree = parsePs(output);

    expect(tree.get(99051)).toBe(98675); // claude -> tmux
    expect(tree.get(99053)).toBe(98675); // claude -> tmux
    expect(tree.get(99055)).toBe(98675); // zsh -> tmux
    expect(tree.get(98675)).toBe(1); // tmux -> launchd
    expect(tree.get(1)).toBe(0); // launchd -> 0
    expect(tree.get(4931)).toBe(99051); // zsh -> claude
    expect(tree.get(82753)).toBe(82750); // bg-spare -> bg-pty-host
  });

  it('handles empty output', () => {
    const tree = parsePs('');
    expect(tree.size).toBe(0);
  });
});

describe('isDescendant', () => {
  it('returns true when pid is descended from ancestor', () => {
    const tree = new Map([
      [1, 0],
      [100, 1],
      [200, 100],
      [300, 200],
    ]);

    expect(isDescendant(300, 1, tree)).toBe(true);
    expect(isDescendant(300, 100, tree)).toBe(true);
    expect(isDescendant(300, 200, tree)).toBe(true);
    expect(isDescendant(200, 1, tree)).toBe(true);
  });

  it('returns false for unrelated pids', () => {
    const tree = new Map([
      [1, 0],
      [100, 1],
      [200, 1],
      [300, 200],
    ]);

    expect(isDescendant(100, 200, tree)).toBe(false);
    expect(isDescendant(300, 100, tree)).toBe(false);
    expect(isDescendant(999, 1, tree)).toBe(false);
  });

  it('returns false rather than looping forever on a cycle', () => {
    const tree = new Map([
      [1, 2],
      [2, 3],
      [3, 1], // cycle
    ]);

    expect(isDescendant(1, 1, tree)).toBe(false);
    expect(isDescendant(2, 1, tree)).toBe(false);
  });

  it('returns false when pid equals ancestor', () => {
    const tree = new Map([[1, 0]]);
    expect(isDescendant(1, 1, tree)).toBe(false);
  });
});

describe('resolveTarget', () => {
  const machine: MachineId = 'local';

  it('matches session to tmux pane using process tree', () => {
    const psOutput = readFileSync(join(fixturesDir, 'ps.txt'), 'utf-8');
    const tree = parsePs(psOutput);

    const panesOutput = readFileSync(join(fixturesDir, 'tmux-list-panes.txt'), 'utf-8');
    const panes = parseListPanes(panesOutput);

    const session: DiscoveredSession = {
      id: 'f9a80099-97b4-495e-8794-ab1e506e1351',
      name: 'pa-fx-tmux',
      cwd: '/private/tmp/pa-fx',
      pid: 99051,
      status: 'busy',
      tmuxPaneHint: null,
      entrypoint: null,
    };

    const target = resolveTarget(session, machine, panes, tree, []);

    expect(target).toEqual({
      kind: 'tmux',
      machine: 'local',
      pane: '%0',
      label: 'pa-fx-tmux:1.1',
    });
  });

  it('returns none when pid is not descended from any pane', () => {
    const tree = new Map([
      [1, 0],
      [100, 1],
      [999, 1], // unrelated pid
    ]);

    const panes: PaneRow[] = [
      { paneId: '%1', panePid: 100, label: 'test:1.1', command: 'claude' },
    ];

    const session: DiscoveredSession = {
      id: 'test-id',
      name: 'unrelated',
      cwd: '/tmp/test',
      pid: 999,
      status: 'idle',
      tmuxPaneHint: null,
      entrypoint: null,
    };

    const target = resolveTarget(session, machine, panes, tree, []);

    expect(target).toEqual({ kind: 'none' });
  });

  it('does not match on pane_current_command', () => {
    const tree = new Map([
      [1, 0],
      [100, 1],
      [200, 100],
    ]);

    const panes: PaneRow[] = [
      { paneId: '%1', panePid: 100, label: 'test:1.1', command: '2.1.329' },
    ];

    const session: DiscoveredSession = {
      id: 'test-id',
      name: 'test-session',
      cwd: '/tmp/test',
      pid: 200,
      status: 'idle',
      tmuxPaneHint: null,
      entrypoint: null,
    };

    const target = resolveTarget(session, machine, panes, tree, []);

    // Should match by process tree, not by command
    expect(target).toEqual({
      kind: 'tmux',
      machine: 'local',
      pane: '%1',
      label: 'test:1.1',
    });
  });
});
