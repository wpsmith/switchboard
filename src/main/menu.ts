// The application menu: Electron's default one, plus Settings… in the app menu (where macOS puts it) and under
// File. Both run settings.open; ⌘, shows on File's only. The window's keybinding (keybindings.json) sees ⌘, first,
// and the menu only answers a key the page didn't take, so one press opens Settings once.
import type { MenuItemConstructorOptions } from 'electron';

export function appMenu(appName: string, run: (command: string) => void): MenuItemConstructorOptions[] {
  const settings = (accelerator?: string): MenuItemConstructorOptions => ({ label: 'Settings…', ...(accelerator && { accelerator }), click: () => run('settings.open') });
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        settings(),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { label: 'File', submenu: [settings('CmdOrCtrl+,'), { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ];
}
