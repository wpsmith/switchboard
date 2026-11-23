import { describe, expect, test } from 'vitest';
import { BUILTIN_SETTINGS, fromFlat, toFlat } from '../../../src/main/config/schema';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';

describe('settings schema', () => {
  test('the defaults round-trip through toFlat and fromFlat unchanged', () => {
    const { settings, warnings } = fromFlat(toFlat(DEFAULT_SETTINGS), BUILTIN_SETTINGS);
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(warnings).toEqual([]);
  });

  test('an empty file gives the defaults', () => {
    expect(fromFlat({}, BUILTIN_SETTINGS).settings).toEqual(DEFAULT_SETTINGS);
  });

  test('a good value applies; an unknown key and a wrong type are warnings and ignored', () => {
    const { settings, warnings } = fromFlat({ 'notify.quiet.on': true, nope: 1, retentionDays: 'x' }, BUILTIN_SETTINGS);
    expect(settings.notify.quiet.on).toBe(true);
    expect(settings.retentionDays).toBe(365);
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).toContain('nope');
    expect(warnings.join('\n')).toContain('retentionDays');
  });

  test('an enum value outside its list, and a map that is not an object, are ignored', () => {
    const { settings, warnings } = fromFlat(
      { 'notify.delivery.blocked': 'loud', 'notify.reminderEveryMin': 45, hosts: ['a'], 'classifier.provider': 'bedrock' },
      BUILTIN_SETTINGS
    );
    expect(settings.notify.delivery.blocked).toBe('panel+sound');
    expect(settings.notify.reminderEveryMin).toBe(30);
    expect(settings.hosts).toEqual({});
    expect(settings.classifier.provider).toBe('bedrock');
    expect(warnings).toHaveLength(3);
  });

  test('sidebar.visible: a boolean, true by default; false is kept and a wrong type is ignored', () => {
    const spec = BUILTIN_SETTINGS.find((s) => s.id === 'sidebar.visible');
    expect(spec).toMatchObject({ type: 'boolean', default: true, category: 'View' });
    expect(fromFlat({}, BUILTIN_SETTINGS).settings.sidebar.visible).toBe(true);
    expect(fromFlat({ 'sidebar.visible': false }, BUILTIN_SETTINGS).settings.sidebar.visible).toBe(false);
    expect(toFlat(fromFlat({ 'sidebar.visible': false }, BUILTIN_SETTINGS).settings)['sidebar.visible']).toBe(false);
    const bad = fromFlat({ 'sidebar.visible': 'no' }, BUILTIN_SETTINGS);
    expect(bad.settings.sidebar.visible).toBe(true);
    expect(bad.warnings).toHaveLength(1);
  });

  test('ids mirror the Settings tree, and app state is not a setting', () => {
    const ids = BUILTIN_SETTINGS.map((s) => s.id);
    for (const id of ['notify.delivery.blocked', 'notify.quiet.from', 'classifier.provider', 'classifier.model', 'classifier.baseUrl',
      'hosts', 'cli.aliases', 'cli.shortName', 'cli.allowSend', 'cli.installed', 'launchAtLogin', 'retentionDays', 'home.view', 'home.sortOrder'])
      expect(ids).toContain(id);
    for (const id of ['hooksOffered', 'imported', 'classifier.setupDismissed', 'preferencesMoved', 'homeSeenAt']) expect(ids).not.toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of BUILTIN_SETTINGS) {
      expect(s.description, s.id).toMatch(/\S/);
      expect(s.category, s.id).toMatch(/\S/);
    }
  });
});
