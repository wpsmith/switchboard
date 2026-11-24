// The application menu: Settings… in the app menu (the macOS place) and under File, both running settings.open;
// ⌘, is shown on one of them only, so the two never both answer it.
import { describe, expect, it, vi } from 'vitest';
import { appMenu } from '../../src/main/menu';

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
