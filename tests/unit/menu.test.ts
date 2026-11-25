// The application menu: Settings… in the app menu (the macOS place) and under File, both running settings.open;
// ⌘, is shown on one of them only, so the two never both answer it. The agent menu: right-click on a sidebar row (ask-for-status spec 5.5, Task 5).
// MOCK: Electron's Menu
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { appMenu, agentMenu } from '../../src/main/menu';
import type { Machine, Session, Ask } from '../../src/shared/types';
import type { StatusFacts } from '../../src/shared/status';

describe('appMenu', () => {
  it('has Settings… in the app menu and in File, both running settings.open, with ⌘, on File only', () => {
    const run = vi.fn();
    const menu = appMenu('Switchboard', run);
    const settings = menu.flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : [])).filter((i) => i.label === 'Settings…');
    expect(settings).toHaveLength(2);
    expect(menu[0]!.label).toBe('Switchboard');
    expect((menu[0]!.submenu as { label?: string }[]).some((i) => i.label === 'Settings…')).toBe(true);
    const file = menu.find((m) => m.label === 'File')!;
    expect((file.submenu as { label?: string; accelerator?: string }[]).find((i) => i.label === 'Settings…')?.accelerator).toBe('CmdOrCtrl+,');
    expect(settings.filter((i) => i.accelerator)).toHaveLength(1);
    for (const i of settings) (i.click as () => void)();
    expect(run.mock.calls).toEqual([['settings.open'], ['settings.open']]);
  });

  it('keeps the standard Edit, View and Window menus, so copy, paste and the rest still work', () => {
    const roles = appMenu('Switchboard', () => {}).map((m) => m.role);
    expect(roles).toEqual(expect.arrayContaining(['editMenu', 'viewMenu', 'windowMenu']));
  });
});

describe('agentMenu', () => {
  const machine: Machine = { id: 'local', label: 'This Mac', state: 'connected', since: Date.now(), enabled: true };
  const session = (o: Partial<Session> = {}): Session => ({
    id: 'test-agent', machine: 'local', name: 'test-agent', cwd: '/Users/me/Projects/demo/test', transcriptPath: '/Users/me/.claude/projects/demo/test.jsonl',
    pid: 4000, status: 'idle', target: { kind: 'tmux', machine: 'local', pane: '%1', label: 'test:0' },
    muted: false, lastActivity: Date.now(), ...o
  });

  it('has five items: Open, Ask for status, Show in terminal, Mute, Remove', () => {
    const run = vi.fn();
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, run);

    expect(menu).toHaveLength(6); // 5 items + 1 separator
    expect(menu[0]?.label).toBe('Open');
    expect(menu[1]?.label).toBe('Ask for status');
    expect(menu[2]?.label).toBe('Show in terminal');
    expect(menu[3]?.type).toBe('separator');
    expect(menu[4]?.label).toBe('Mute notifications');
    expect(menu[5]?.label).toBe('Remove from Switchboard');
  });

  it('shows accelerators for Ask (⇧⌘U), Mute (⇧⌘M) and Remove (⌫)', () => {
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, vi.fn());

    expect(menu[1]?.accelerator).toBe('Shift+Cmd+U');
    expect(menu[1]?.registerAccelerator).toBe(false);
    expect(menu[4]?.accelerator).toBe('Shift+Cmd+M');
    expect(menu[4]?.registerAccelerator).toBe(false);
    expect(menu[5]?.accelerator).toBe('Backspace');
    expect(menu[5]?.registerAccelerator).toBe(false);
  });

  it('disabled Ask for status shows blockedWhy as sublabel', () => {
    const ended = session({ status: 'ended' });
    const menu = agentMenu(ended, machine, [], undefined, undefined, Date.now(), 5, vi.fn());

    const askItem = menu[1];
    expect(askItem?.enabled).toBe(false);
    expect(askItem?.sublabel || askItem?.toolTip).toContain('session has ended');
  });

  it('when clicking would show the previous update, sublabel says so', () => {
    const s = session();
    const now = Date.now();
    const facts: StatusFacts = {
      last: { itemId: 'x', ts: now - 3 * 60_000, text: 'update', asked: { itemId: 'q', ts: now - 5 * 60_000, text: 'status?' } },
      since: 0,
      idleAt: now - 2 * 60_000
    };
    const menu = agentMenu(s, machine, [], facts, undefined, now, 5, vi.fn());

    const askItem = menu[1];
    expect(askItem?.enabled).toBe(true);
    expect(askItem?.sublabel || askItem?.toolTip).toMatch(/Shows the status from|3 min old/);
  });

  it('while pending, sublabel says "Asked X ago; no reply yet. Shows that"', () => {
    const s = session({ status: 'busy' });
    const now = Date.now();
    const facts: StatusFacts = {
      pending: { ts: now - 60_000 },
      since: 0
    };
    const menu = agentMenu(s, machine, [], facts, undefined, now, 5, vi.fn());

    const askItem = menu[1];
    expect(askItem?.enabled).toBe(true);
    expect(askItem?.sublabel || askItem?.toolTip).toMatch(/Asked .* ago; no reply yet/);
  });

  it('runs agent.open, agent.showInTerminal, agent.toggleMute, agent.remove through the registry', () => {
    const run = vi.fn();
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, run);

    (menu[0]?.click as () => void)?.(); // Open
    expect(run).toHaveBeenLastCalledWith('agent.open', { id: 'test-agent' });

    (menu[2]?.click as () => void)?.(); // Show in terminal
    expect(run).toHaveBeenLastCalledWith('agent.showInTerminal', { id: 'test-agent' });

    (menu[4]?.click as () => void)?.(); // Mute
    expect(run).toHaveBeenLastCalledWith('agent.toggleMute', { id: 'test-agent' });

    (menu[5]?.click as () => void)?.(); // Remove (with confirm)
    expect(run).toHaveBeenLastCalledWith('agent.remove', { id: 'test-agent' });
  });
});
