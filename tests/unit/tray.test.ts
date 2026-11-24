// Menu bar item: title count and menu (spec 6.1, 6.9 mute switch, prototype marker 1). No mocks.
import { describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { askTarget, loginItemChange, trayMenu, trayTitle } from '../../src/main/tray';
import type { Ask, Machine, Snapshot } from '../../src/shared/types';

const FIXTURE: Snapshot = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/snapshot-core.json'), 'utf8'));
const ask = (i: number, since = i): Ask => ({ ...FIXTURE.asks[0], id: `x${i}`, since });
const machine = (id: string, state: Machine['state']): Machine => ({ id, label: id, state, since: 0, enabled: true });
const actions = () => ({ openAsk: vi.fn(), open: vi.fn(), setSoundsOn: vi.fn(), checkForUpdates: vi.fn(), installUpdate: vi.fn(), runCommand: vi.fn(), quit: vi.fn() });

describe('trayTitle', () => {
  test('counts open asks plus signed-out machines', () => {
    const s = { ...FIXTURE, asks: [1, 2, 3, 4, 5, 6].map((i) => ask(i)),
      machines: [machine('local', 'connected'), machine('dev', 'signed-out'), machine('ws', 'unreachable')] };
    expect(trayTitle(s)).toBe('7');
  });

  test('a signed-out machine with its machine ask counts once (spec 6.8)', () => {
    const signIn: Ask = { ...FIXTURE.asks[0], id: 'machine:dev', sessionId: null, machine: 'dev', kind: 'machine' };
    const s = { ...FIXTURE, asks: [ask(1), signIn], machines: [machine('local', 'connected'), machine('dev', 'signed-out')] };
    expect(trayTitle(s)).toBe('2');
  });

  test('is empty when nothing is waiting', () => {
    expect(trayTitle({ ...FIXTURE, asks: [], machines: [machine('local', 'connected')] })).toBe('');
  });
});

describe('trayMenu', () => {
  test('lists open asks oldest first, then Open Switchboard, Mute sounds, Check for updates, Install and Quit', () => {
    const labels = trayMenu(FIXTURE, actions()).map((i) => i.type === 'separator' ? '---' : i.label);
    expect(labels).toEqual([
      'claymore-b8: Which SMTP port should Mailpit use locally, 1025 or 2525?',
      'stretch-3f: Should the permit export include cancelled works?',
      'cutlass: Review the filters panel layouts in Lavish',
      'product-cutlass-dashboard: Which Jira project key should the epic links use, CUT or PCD?',
      '---', 'Open Switchboard', 'Mute sounds', 'Check for updates', 'Install the switchboard command', '---', 'Quit'
    ]);
  });

  test('Install runs app.installCommand; once installed, the item is Uninstall (spec 5.5)', () => {
    const a = actions();
    const pick = (s: Snapshot, label: string) => trayMenu(s, a).find((i) => i.label === label)!.click!({} as never, undefined, {} as never);
    pick(FIXTURE, 'Install the switchboard command');
    pick({ ...FIXTURE, settings: { ...FIXTURE.settings, cli: { ...FIXTURE.settings.cli, installed: true } } }, 'Uninstall the switchboard command');
    expect(a.runCommand.mock.calls).toEqual([['app.installCommand'], ['app.uninstallCommand']]);
  });

  test('says nothing is waiting when there are no asks', () => {
    const [first] = trayMenu({ ...FIXTURE, asks: [] }, actions());
    expect(first).toMatchObject({ label: 'Nothing is waiting on you.', enabled: false });
  });

  test('picking an ask opens it', () => {
    const a = actions();
    trayMenu(FIXTURE, a)[0].click!({} as never, undefined, {} as never);
    expect(a.openAsk).toHaveBeenCalledWith('a1');
  });

  test('Mute sounds is a checkbox that turns sounds off and on', () => {
    const a = actions();
    const mute = trayMenu(FIXTURE, a).find((i) => i.label === 'Mute sounds')!;
    expect(mute).toMatchObject({ type: 'checkbox', checked: false });
    // Electron flips `checked` before calling click.
    mute.click!({ checked: true } as never, undefined, {} as never);
    expect(a.setSoundsOn).toHaveBeenLastCalledWith(false);

    const muted = { ...FIXTURE, settings: { ...FIXTURE.settings, notify: { ...FIXTURE.settings.notify, soundsOn: false } } };
    const again = trayMenu(muted, a).find((i) => i.label === 'Mute sounds')!;
    expect(again.checked).toBe(true);
    again.click!({ checked: false } as never, undefined, {} as never);
    expect(a.setSoundsOn).toHaveBeenLastCalledWith(true);
  });
});

describe('trayMenu updates (spec 6.12)', () => {
  const click = (items: ReturnType<typeof trayMenu>, label: string) => items.find((i) => i.label === label)!.click!({} as never, undefined, {} as never);

  test('Check for updates checks', () => {
    const a = actions();
    click(trayMenu(FIXTURE, a), 'Check for updates');
    expect(a.checkForUpdates).toHaveBeenCalled();
  });

  test('a ready update leads the menu with its three choices', () => {
    const a = actions();
    const items = trayMenu({ ...FIXTURE, update: { version: '0.2.0', state: 'ready' } }, a);
    expect(items.slice(0, 5).map((i) => (i.type === 'separator' ? '---' : i.label))).toEqual(['Switchboard 0.2.0 is ready', 'Restart now', 'Install when I quit', 'Later', '---']);
    expect(items[0].enabled).toBe(false);
    click(items, 'Restart now');
    click(items, 'Install when I quit');
    click(items, 'Later');
    expect(a.installUpdate.mock.calls).toEqual([['now'], ['quit'], ['later']]);
  });

  test('an update waiting for quit offers Restart now', () => {
    const items = trayMenu({ ...FIXTURE, update: { version: '0.2.0', state: 'on-quit' } }, actions());
    expect(items.slice(0, 3).map((i) => (i.type === 'separator' ? '---' : i.label))).toEqual(['Switchboard 0.2.0 installs when you quit', 'Restart now', '---']);
  });
});

describe('askTarget', () => {
  test("a session's ask opens that session on the ask", () => {
    expect(askTarget(FIXTURE, 'a1')).toEqual({ sessionId: FIXTURE.asks[0].sessionId, askId: 'a1' });
  });

  test("a signed-out machine's ask opens the Sign in to AWS dialog for that machine (spec 6.8)", () => {
    const signIn: Ask = { ...FIXTURE.asks[0], id: 'machine:dev', sessionId: null, machine: 'dev', kind: 'machine' };
    expect(askTarget({ ...FIXTURE, asks: [signIn] }, 'machine:dev')).toEqual({ askId: 'machine:dev', signin: 'dev' });
  });

  test('an ask that has gone opens nothing', () => {
    expect(askTarget(FIXTURE, 'gone')).toBeNull();
  });
});

describe('loginItemChange (launchAtLogin)', () => {
  const at = (on: boolean): Snapshot => ({ ...FIXTURE, settings: { ...FIXTURE.settings, launchAtLogin: on } });
  test('the first Snapshot registers the setting, a change applies it, and an unchanged one does nothing', () => {
    expect(loginItemChange(at(true), null)).toBe(true);
    expect(loginItemChange(at(true), true)).toBeNull();
    expect(loginItemChange(at(false), true)).toBe(false);
    expect(loginItemChange(at(true), false)).toBe(true);
  });
});
