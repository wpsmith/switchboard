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

  test('the appearance settings are in the schema', () => {
    const ids = BUILTIN_SETTINGS.map((s) => s.id);
    expect(ids).toContain('appearance.palette');
    expect(ids).toContain('appearance.mode');
    expect(ids).toContain('appearance.markFollowsAccent');
    expect(ids).toContain('appearance.customPalettes');

    const palette = BUILTIN_SETTINGS.find((s) => s.id === 'appearance.palette');
    expect(palette).toMatchObject({ type: 'string', default: 'switchboard', category: 'Appearance' });

    const mode = BUILTIN_SETTINGS.find((s) => s.id === 'appearance.mode');
    expect(mode).toMatchObject({ type: 'enum', default: 'system', category: 'Appearance' });

    const mark = BUILTIN_SETTINGS.find((s) => s.id === 'appearance.markFollowsAccent');
    expect(mark).toMatchObject({ type: 'boolean', default: true, category: 'Appearance' });

    const custom = BUILTIN_SETTINGS.find((s) => s.id === 'appearance.customPalettes');
    expect(custom).toMatchObject({ type: 'list', category: 'Appearance' });
    expect(custom!.default).toEqual([]);
  });

  test('a list setting takes an array and warns on anything else', () => {
    const bad = fromFlat({ 'appearance.customPalettes': {} }, BUILTIN_SETTINGS);
    expect(bad.settings.appearance.customPalettes).toEqual([]);
    expect(bad.warnings).toHaveLength(1);
    expect(bad.warnings[0]).toBe('"appearance.customPalettes" should be a list; the default is used.');

    const good = fromFlat({ 'appearance.customPalettes': [{ id: 'custom:test', name: 'Test' }] }, BUILTIN_SETTINGS);
    expect(good.settings.appearance.customPalettes).toEqual([{ id: 'custom:test', name: 'Test' }]);
    expect(good.warnings).toEqual([]);
  });

  test('appearance.mode enum values', () => {
    const mode = BUILTIN_SETTINGS.find((s) => s.id === 'appearance.mode');
    expect(mode?.enum).toEqual(['system', 'light', 'dark']);
  });
});
