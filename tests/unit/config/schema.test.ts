import { describe, expect, test } from 'vitest';
import { BUILTIN_SETTINGS, fromFlat, settingsJsonSchema, toFlat } from '../../../src/main/config/schema';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import { DEFAULT_STATUS_PROMPT } from '../../../src/shared/status';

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
      'hosts', 'cli.aliases', 'cli.shortName', 'cli.allowSend', 'cli.installed', 'launchAtLogin', 'retentionDays', 'home.view', 'home.sortOrder', 'setup.checkUpdates', 'setup.autoUpdateClaude'])
      expect(ids).toContain(id);
    for (const id of ['hooksOffered', 'setupOffered', 'imported', 'classifier.setupDismissed', 'preferencesMoved', 'homeSeenAt']) expect(ids).not.toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of BUILTIN_SETTINGS) {
      expect(s.description, s.id).toMatch(/\S/);
      expect(s.category, s.id).toMatch(/\S/);
    }
  });

  test('notify.stackAfterSec: a number of seconds from 0 to 3600, default 60 (spec 6.9, the stack)', () => {
    expect(BUILTIN_SETTINGS.find((s) => s.id === 'notify.stackAfterSec')).toMatchObject({ type: 'number', default: 60, category: 'Notifications', min: 0, max: 3600 });
  });

  test('the Status settings: the prompt, and reuseWithinMin from 0 to 120 (ask-for-status spec 5.8)', () => {
    const of = (id: string) => BUILTIN_SETTINGS.find((s) => s.id === id);
    expect(of('status.prompt')).toMatchObject({ type: 'string', default: DEFAULT_STATUS_PROMPT, category: 'Status' });
    expect(of('status.prompt')?.description).toBe('What Ask for status types. Empty or whitespace sends the default.'); // spec 5.8, word for word
    expect(of('status.reuseWithinMin')).toMatchObject({ type: 'number', default: 5, category: 'Status', min: 0, max: 120 });
    expect(of('status.reuseWithinMin')?.description).toBe('Minutes after a status update during which Ask for status shows that update instead of asking again. 0 turns it off.');
    expect(DEFAULT_SETTINGS.status).toEqual({ prompt: DEFAULT_STATUS_PROMPT, reuseWithinMin: 5 });
    for (const [v, used] of [[0, 0], [120, 120], [7.5, 7.5], [-1, 5], [121, 5], ['3', 5]] as const) {
      const r = fromFlat({ 'status.reuseWithinMin': v }, BUILTIN_SETTINGS);
      expect(r.settings.status.reuseWithinMin, String(v)).toBe(used);
      expect(r.warnings, String(v)).toHaveLength(used === v ? 0 : 1);
    }
    expect(fromFlat({ 'status.reuseWithinMin': 121 }, BUILTIN_SETTINGS).warnings[0]).toBe('"status.reuseWithinMin" should be a number from 0 to 120; the default is used.');
    const props = (settingsJsonSchema(BUILTIN_SETTINGS) as { properties: Record<string, object> }).properties;
    expect(props['status.reuseWithinMin']).toMatchObject({ type: 'number', minimum: 0, maximum: 120, default: 5 });
    expect(fromFlat({}, BUILTIN_SETTINGS).settings.status).toEqual(DEFAULT_SETTINGS.status);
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

  test('the Beta settings (cafe spec 3.1)', () => {
    const by = (id: string) => BUILTIN_SETTINGS.find((s) => s.id === id);
    const ids = ['beta.cafe', 'beta.cafeTheme', 'beta.cafeArchivedShown', 'beta.cafeSounds', 'beta.cafePlayer.model', 'beta.cafePlayer.colours', 'beta.cafePlayer.accessories', 'beta.cafePlayer.wheelchair', 'beta.cafePoints'];
    expect(ids.map((id) => by(id)?.category)).toEqual(Array(9).fill('Beta'));
    expect(by('beta.cafePlayer.accessories')).toMatchObject({ type: 'list', default: [], json: { items: { enum: ['glasses', 'sunglasses', 'hearing'] }, uniqueItems: true } });
    expect(by('beta.cafePlayer.wheelchair')).toMatchObject({ type: 'boolean', default: false });
    expect(by('beta.cafePoints')).toMatchObject({ type: 'boolean', default: true });
    expect(by('beta.cafe')).toMatchObject({ type: 'boolean', default: false });
    expect(by('beta.cafeTheme')).toMatchObject({ type: 'string', default: 'corner-cafe' });
    expect(by('beta.cafeArchivedShown')).toMatchObject({ type: 'number', default: 5, min: 0, max: 10 });
    expect(by('beta.cafeSounds')).toMatchObject({ type: 'boolean', default: false });
    expect(by('beta.cafePlayer.model')).toMatchObject({ type: 'string', default: '' });
    expect(by('beta.cafePlayer.colours')).toMatchObject({ type: 'map', default: {}, json: { additionalProperties: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } } });
  });
});
