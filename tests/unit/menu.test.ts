// The application menu: Settings… in the app menu (the macOS place) and under File, both running settings.open;
// ⌘, is shown on one of them only, so the two never both answer it. The agent menu: right-click on a sidebar row (ask-for-status spec 5.5, Task 5).
// Both build plain templates (no Electron Menu, nothing mocked); Core pops the agent menu (core.status.test.ts).
import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { appMenu, agentMenu, notifyMenu, panelMenu } from '../../src/main/menu';
import type { Machine, Resend, Session } from '../../src/shared/types';
import type { StatusFacts } from '../../src/shared/status';

describe('appMenu', () => {
  it('has Settings… in the app menu and in File, both running settings.open, with ⌘, on File only', () => {
    const run = vi.fn();
    const menu = appMenu('Switchboard', run, vi.fn(), vi.fn());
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

  it('has seven items: Open, Ask for status, Summarize thread, Show in terminal, Notifications, Archive, Remove', () => {
    const run = vi.fn();
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, run, vi.fn());

    expect(menu).toHaveLength(8); // 7 items + 1 separator
    expect(menu[0]?.label).toBe('Open');
    expect(menu[1]?.label).toBe('Ask for status');
    expect(menu[2]?.label).toBe('Summarize thread');
    expect(menu[3]?.label).toBe('Show in terminal');
    expect(menu[4]?.type).toBe('separator');
    expect(menu[5]?.label).toBe('Notifications');
    expect(menu[6]?.label).toBe('Archive');
    expect(menu[7]?.label).toBe('Remove from Switchboard');
  });

  it('shows accelerators for Ask (⇧⌘U), Mute (⇧⌘M) and Remove (⌫)', () => {
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, vi.fn(), vi.fn());

    expect(menu[1]?.accelerator).toBe('Shift+Cmd+U');
    expect(menu[1]?.registerAccelerator).toBe(false);
    const mute = (menu[5]?.submenu as MenuItemConstructorOptions[])[0];
    expect(mute?.accelerator).toBe('Shift+Cmd+M');
    expect(mute?.registerAccelerator).toBe(false);
    expect(menu[7]?.accelerator).toBe('Backspace');
    expect(menu[7]?.registerAccelerator).toBe(false);
  });

  it('disabled Ask for status shows blockedWhy as sublabel', () => {
    const ended = session({ status: 'ended' });
    const menu = agentMenu(ended, machine, [], undefined, undefined, Date.now(), 5, vi.fn(), vi.fn());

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
    const menu = agentMenu(s, machine, [], facts, undefined, now, 5, vi.fn(), vi.fn());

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
    const menu = agentMenu(s, machine, [], facts, undefined, now, 5, vi.fn(), vi.fn());

    const askItem = menu[1];
    expect(askItem?.enabled).toBe(true);
    expect(askItem?.sublabel || askItem?.toolTip).toMatch(/Asked .* ago; no reply yet/);
  });

  it('runs agent.open, agent.showInTerminal, agent.toggleMute, agent.archive, agent.remove through the registry', () => {
    const run = vi.fn();
    const s = session();
    const menu = agentMenu(s, machine, [], undefined, undefined, Date.now(), 5, run, vi.fn());

    (menu[0]?.click as () => void)?.(); // Open
    expect(run).toHaveBeenLastCalledWith('agent.open', { id: 'test-agent' });

    (menu[3]?.click as () => void)?.(); // Show in terminal
    expect(run).toHaveBeenLastCalledWith('agent.showInTerminal', { id: 'test-agent' });

    ((menu[5]?.submenu as MenuItemConstructorOptions[])[0]?.click as () => void)?.(); // Mute
    expect(run).toHaveBeenLastCalledWith('agent.toggleMute', { id: 'test-agent' });

    (menu[6]?.click as () => void)?.(); // Archive, at once
    expect(run).toHaveBeenLastCalledWith('agent.archive', { id: 'test-agent' });

    (menu[7]?.click as () => void)?.(); // Remove, with the confirm ⌫ shows
    expect(run).toHaveBeenLastCalledWith('agent.remove', { id: 'test-agent', confirm: true });
  });

  it('Mute this session is a checkbox in Notifications, ticked while the agent is muted', () => {
    for (const muted of [false, true]) {
      const mute = (agentMenu(session({ muted }), machine, [], undefined, undefined, Date.now(), 5, vi.fn(), vi.fn())[5]!.submenu as MenuItemConstructorOptions[])[0];
      expect(mute).toMatchObject({ type: 'checkbox', checked: muted, label: 'Mute this session' });
    }
  });

  it("Ask for status runs in the window, so the icon's handler shows its card, dialog or toast", () => {
    const run = vi.fn(), toWindow = vi.fn();
    const menu = agentMenu(session(), machine, [], undefined, undefined, Date.now(), 5, run, toWindow);
    (menu[1]?.click as () => void)();
    expect(toWindow).toHaveBeenCalledWith({ id: 'agent.askStatus', args: { id: 'test-agent' } });
    expect(run).not.toHaveBeenCalled();
  });

  it('Summarize thread runs in the window, which opens the thread with its summary panel', () => {
    const run = vi.fn(), toWindow = vi.fn();
    const menu = agentMenu(session(), machine, [], undefined, undefined, Date.now(), 5, run, toWindow);
    (menu[2]?.click as () => void)();
    expect(toWindow).toHaveBeenCalledWith({ id: 'agent.summarize', args: { id: 'test-agent' } });
    expect(run).not.toHaveBeenCalled();
  });

  it('a status prompt queued in auto-resend: the sublabel says Waiting to ask, with its count', () => {
    const resends: Resend[] = [{ id: 'r1', sessionId: 'test-agent', text: 'status?', tries: 1, of: 3, state: 'waiting', detail: '', status: true }];
    const ask = agentMenu(session(), machine, [], undefined, resends, Date.now(), 5, vi.fn(), vi.fn())[1]!;
    expect(ask.enabled).toBe(true);
    expect(ask.sublabel).toBe("Waiting to ask — Claude's input box isn't showing (resend 2 of 3)");
  });
});

// Notification rules spec 6: the snooze menus (the agent menu's Notifications, the thread bell, the panel).
describe('notifyMenu and panelMenu', () => {
  const s = { id: 'S1', name: 'api-refactor', muted: false } as Session;
  const now = new Date('2026-12-03T12:00:00');
  const items = (m: MenuItemConstructorOptions[]) => m.filter((x) => x.type !== 'separator');
  const click = (m: MenuItemConstructorOptions[], label: string) => (m.find((x) => x.label === label)?.click as () => void)();

  it('mutes, snoozes the session or every session of its name, and opens its rules', () => {
    const run = vi.fn();
    const m = notifyMenu(s, [], now, run);
    expect(items(m).map((x) => x.label)).toEqual(['Mute this session', 'Snooze this session for 1 hour', 'Snooze this session until tomorrow', 'Snooze api-refactor', 'Notification rules for api-refactor…']);
    click(m, 'Snooze this session for 1 hour');
    expect(run).toHaveBeenLastCalledWith('notify.snooze', { id: 'S1', scope: 'session', for: '1h' });
    const agent = m.find((x) => x.label === 'Snooze api-refactor')!.submenu as MenuItemConstructorOptions[];
    expect(agent.map((x) => x.label)).toEqual(['For 1 hour', 'Until tomorrow', 'Until I turn it back on']);
    (agent[2]!.click as () => void)();
    expect(run).toHaveBeenLastCalledWith('notify.snooze', { id: 'S1', scope: 'agent', for: 'off' });
    click(m, 'Notification rules for api-refactor…');
    expect(run).toHaveBeenLastCalledWith('settings.open', { screen: 'notifications', agent: 'api-refactor' });
  });

  it('while the session or its agent is snoozed, Resume comes first, saying until when', () => {
    const run = vi.fn();
    const m = notifyMenu(s, [{ agent: 'api-refactor', until: '2026-12-03T16:05:00' }, { types: ['info'], until: '2026-12-04T00:00:00' }], now, run);
    expect(m[0]).toMatchObject({ label: 'Resume notifications', sublabel: 'Snoozed until 16:05' });
    (m[0]!.click as () => void)();
    expect(run).toHaveBeenLastCalledWith('notify.resume', { id: 'S1', scope: 'agent' });
    expect(notifyMenu(s, [{ agent: 'api-refactor', until: '2026-12-03T11:00:00' }], now, run)[0]?.label).toBe('Mute this session');
  });

  it("the panel's menu snoozes its type, its agent, or mutes its session", () => {
    const run = vi.fn();
    const m = panelMenu({ event: 'turn-finished', sessionId: 'S1' }, s, run);
    expect(m.map((x) => x.label ?? x.type)).toEqual([
      'Finished', 'Snooze for 1 hour', 'Snooze until tomorrow', 'Until I turn it back on', 'separator',
      'api-refactor', 'Snooze for 1 hour', 'Snooze until tomorrow', 'Mute this session', 'separator', 'Notification settings…'
    ]);
    (m[1]!.click as () => void)();
    expect(run).toHaveBeenLastCalledWith('notify.snooze', { type: 'turn-finished', for: '1h' });
    (m[7]!.click as () => void)();
    expect(run).toHaveBeenLastCalledWith('notify.snooze', { id: 'S1', scope: 'agent', for: 'tomorrow' });
    (m[8]!.click as () => void)();
    expect(run).toHaveBeenLastCalledWith('agent.toggleMute', { id: 'S1' });
    expect(panelMenu({ event: 'machine', sessionId: null }, undefined, run).map((x) => x.label ?? x.type)).toEqual(['Machine', 'Snooze for 1 hour', 'Snooze until tomorrow', 'Until I turn it back on', 'separator', 'Notification settings…']);
  });
});
