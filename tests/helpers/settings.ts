import path from 'node:path';
import { BUILTIN_SETTINGS } from '../../src/main/config/schema';
import { SettingsStore } from '../../src/main/config/settings-store';

/** A SettingsStore on `<dir>/User/settings.json`, loaded; the file is made only when something is set. */
export function tempSettings(dir: string): SettingsStore {
  const s = new SettingsStore(path.join(dir, 'User', 'settings.json'), BUILTIN_SETTINGS, () => {});
  s.load();
  return s;
}
