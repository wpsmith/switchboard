import type { MachineId, ReplyTarget } from '../../shared/types.js';
import type { DiscoveredSession } from './discover.js';

export interface PaneRow {
  paneId: string;
  panePid: number;
  label: string;
  command: string;
}

export function parseListPanes(stdout: string): PaneRow[] {
  const lines = stdout.trim().split('\n').filter(line => line.length > 0);
  return lines.map(line => {
    const parts = line.split(' ');
    return {
      paneId: parts[0],
      panePid: parseInt(parts[1], 10),
      label: parts[2],
      command: parts[3],
    };
  });
}

export function parsePs(stdout: string): Map<number, number> {
  const tree = new Map<number, number>();
  const lines = stdout.trim().split('\n').filter(line => line.length > 0);

  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2) {
      const pid = parseInt(parts[0], 10);
      const ppid = parseInt(parts[1], 10);
      if (!isNaN(pid) && !isNaN(ppid)) {
        tree.set(pid, ppid);
      }
    }
  }

  return tree;
}

export function isDescendant(pid: number, ancestor: number, tree: Map<number, number>): boolean {
  if (pid === ancestor) {
    return false;
  }

  const visited = new Set<number>();
  let current = pid;
  let foundAncestor = false;

  while (true) {
    if (visited.has(current)) {
      // Cycle detected
      return false;
    }

    visited.add(current);

    if (current === ancestor) {
      foundAncestor = true;
    }

    const parent = tree.get(current);
    if (parent === undefined) {
      return foundAncestor;
    }

    current = parent;
  }
}

export function resolveTarget(
  s: DiscoveredSession,
  machine: MachineId,
  panes: PaneRow[],
  tree: Map<number, number>,
  herdrPanes: { pane: string; label: string; pid: number }[]
): ReplyTarget {
  if (s.pid === null) {
    return { kind: 'none' };
  }

  // Check tmux panes first
  for (const pane of panes) {
    if (isDescendant(s.pid, pane.panePid, tree) || s.pid === pane.panePid) {
      return {
        kind: 'tmux',
        machine,
        pane: pane.paneId,
        label: pane.label,
      };
    }
  }

  // Check herdr panes
  for (const pane of herdrPanes) {
    if (isDescendant(s.pid, pane.pid, tree) || s.pid === pane.pid) {
      return {
        kind: 'herdr',
        machine,
        pane: pane.pane,
        label: pane.label,
      };
    }
  }

  return { kind: 'none' };
}
