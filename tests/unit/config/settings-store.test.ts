import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { movePreferences, SettingsStore } from '../../../src/main/config/settings-store';
import { BUILTIN_SETTINGS, toFlat } from '../../../src/main/config/schema';
import { parseJsonc } from '../../../src/main/config/jsonc';
import { openDb } from '../../../src/main/store/db';
import { Repo } from '../../../src/main/store/repo';
import { DEFAULT_SETTINGS } from '../../../src/shared/defaults';
import type { Settings } from '../../../src/shared/types';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-settings-'));
  file = path.join(dir, 'User', 'settings.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (): string => fs.readFileSync(file, 'utf8');
const store = (onChange = (): void => {}): SettingsStore => {
  const s = new SettingsStore(file, BUILTIN_SETTINGS, onChange);
  s.load();
  return s;
};

describe('SettingsStore', () => {
  test('update writes a dotted key and keeps the comments', () => {
    write('{\n  // mine\n  "notify.quiet.on": true /* also mine */\n}\n');
    const s = store();
    s.update({ notify: { soundsOn: false } });
    const text = read();
    expect(text).toContain('// mine');
    expect(text).toContain('/* also mine */');
    expect(parseJsonc(text).value).toEqual({ 'notify.quiet.on': true, 'notify.soundsOn': false });
    expect(s.get().notify.soundsOn).toBe(false);
    expect(s.get().notify.quiet.on).toBe(true);
  });

  test('update with the default value removes the key', () => {
    write('{\n  "notify.soundsOn": false,\n  "retentionDays": 30\n}\n');
    const s = store();
    s.update({ notify: { soundsOn: true } });
    expect(parseJsonc(read()).value).toEqual({ retentionDays: 30 });
  });

  test("the New session form's Settings choice is kept in settings.json (spec 6.10)", () => {
    const s = store();
    s.update({ launch: { settingsFile: '/x/.claude/settings.og.json' } });
    expect(parseJsonc(read()).value).toEqual({ 'launch.settingsFile': '/x/.claude/settings.og.json' });
    expect(store().get().launch?.settingsFile).toBe('/x/.claude/settings.og.json');
  });

  test('a map merges like the old settings did', () => {
    const s = store();
    s.update({ hosts: { a: true } });
    s.update({ hosts: { b: false } });
    expect(s.get().hosts).toEqual({ a: true, b: false });
    expect(parseJsonc(read()).value).toEqual({ hosts: { a: true, b: false } });
  });

  test('in a map, null removes its entry, at any depth (notify.agents)', () => {
    const s = store();
    s.update({ notify: { agents: { a: { update: 'off', info: 'panel' }, b: { blocked: 'badge' } } } });
    s.update({ notify: { agents: { a: { update: null }, b: null } } } as never);
    expect(s.get().notify.agents).toEqual({ a: { info: 'panel' } });
    expect(parseJsonc(read()).value).toEqual({ 'notify.agents': { a: { info: 'panel' } } });
  });

  test('Review Focus 1: a hand edit between load and update survives the update', () => {
    write('{\n  "retentionDays": 30\n}\n');
    const s = store();
    write('{\n  "retentionDays": 30,\n  // typed by hand\n  "launchAtLogin": false\n}\n');
    s.update({ notify: { soundsOn: false } });
    const text = read();
    expect(text).toContain('// typed by hand');
    expect(parseJsonc(text).value).toEqual({ retentionDays: 30, launchAtLogin: false, 'notify.soundsOn': false });
    expect(s.get().launchAtLogin).toBe(false);
  });

  test('Review Focus 2: a missing file or folder gives the defaults and no problems; update creates both', () => {
    const s = store();
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    expect(s.problems()).toEqual([]);
    expect(fs.existsSync(path.dirname(file))).toBe(false);
    s.update({ retentionDays: 90 });
    expect(parseJsonc(read()).value).toEqual({ retentionDays: 90 });
  });

  test('an empty or comment-only file is like a missing one', () => {
    write('// nothing yet\n');
    const s = store();
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    expect(s.problems()).toEqual([]);
    s.update({ retentionDays: 90 });
    expect(read()).toContain('// nothing yet');
    expect(s.get().retentionDays).toBe(90);
  });

  test('a broken file after a good one keeps the last good settings, with a notice naming the line', () => {
    write('{ "retentionDays": 30 }');
    const s = store();
    write('{\n  "retentionDays": 30,,\n}');
    s.load();
    expect(s.get().retentionDays).toBe(30);
    const [p] = s.problems();
    expect(p.file).toBe(file);
    expect(p.line).toBe(2);
    expect(p.message).toMatch(/^settings\.json has an error on line 2: .+\. Your last saved settings are still in use\.$/);
  });

  test('a file already broken at startup says the defaults are in use, since nothing good was read', () => {
    write('{\n  "retentionDays": 30,,\n}');
    const s = store();
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    const [p] = s.problems();
    expect(p.line).toBe(2);
    expect(p.message).toMatch(/^settings\.json has an error on line 2: .+\. Switchboard is using its default settings until it's fixed\.$/);
    write('{ "retentionDays": 30 }');
    s.load();
    write('{ "retentionDays": 30,, }');
    s.load();
    expect(s.problems()[0].message).toMatch(/Your last saved settings are still in use\.$/);
  });

  test('null resets a setting whose default is unset: the key goes', () => {
    write('{\n  "classifier.region": "eu-west-1",\n  "retentionDays": 30\n}\n');
    const s = store();
    s.update({ classifier: { region: null } } as never);
    expect(parseJsonc(read()).value).toEqual({ retentionDays: 30 });
    expect(s.get().classifier.region).toBeUndefined();
  });

  test('a patch value of the wrong type is ignored for that key, never written (the IPC patch is unchecked)', () => {
    write('{\n  "retentionDays": 30\n}\n');
    const s = store();
    s.update({ retentionDays: 'soon', notify: { soundsOn: 1, quiet: { on: true } }, hosts: [] } as never);
    expect(parseJsonc(read()).value).toEqual({ retentionDays: 30, 'notify.quiet.on': true });
    expect(s.problems()).toEqual([]);
  });

  test('an update to a broken file never rewrites it: it throws, and the notice shows', () => {
    write('{ "retentionDays": 30,, }');
    const s = store();
    expect(() => s.update({ retentionDays: 90 })).toThrow();
    expect(read()).toBe('{ "retentionDays": 30,, }');
    expect(s.problems()[0].message).toMatch(/^settings\.json has an error on line 1/);
  });

  test('a file that is not an object is a problem, not a crash', () => {
    write('[1, 2]');
    const s = store();
    expect(s.get()).toEqual(DEFAULT_SETTINGS);
    expect(s.problems()).toHaveLength(1);
    expect(() => s.update({ retentionDays: 90 })).toThrow();
    expect(read()).toBe('[1, 2]');
  });

  test('Review Focus 4: an unknown key survives every write untouched, with one warning', () => {
    write('{\n  "plugin.zzz": { "x": [1, 2] }\n}\n');
    const s = store();
    expect(s.problems()).toHaveLength(1);
    expect(s.problems()[0].message).toContain('plugin.zzz');
    s.update({ notify: { soundsOn: false } });
    s.update({ retentionDays: 7 });
    expect(read()).toContain('"plugin.zzz": { "x": [1, 2] }');
    expect(s.problems()).toHaveLength(1);
  });

  test('a patch with only app state in it leaves the file alone, even a broken one', () => {
    write('{ broken');
    const s = store();
    s.update({ hooksOffered: true, imported: true, classifier: { setupDismissed: true } });
    expect(read()).toBe('{ broken');
  });

  test('the watcher: an outside write fires onChange once within 1 s, and the app\'s own write does not', async () => {
    let n = 0;
    const s = store(() => n++);
    const stop = s.watch();
    try {
      s.update({ retentionDays: 90 }); // the app's own write
      await new Promise((r) => setTimeout(r, 400));
      expect(n).toBe(0);
      write('{ "retentionDays": 12 }');
      await expect.poll(() => n, { timeout: 1000 }).toBe(1);
      await new Promise((r) => setTimeout(r, 400));
      expect(n).toBe(1);
      expect(s.get().retentionDays).toBe(12);
    } finally {
      stop();
    }
  });
});

describe('movePreferences', () => {
  const insertBlob = (dbPath: string, blob: unknown): void => {
    openDb(dbPath).prepare('INSERT INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify(blob));
  };

  test('writes only the changed values, keeps a backup, sets the flag, and runs once', () => {
    const dbPath = path.join(dir, 'inbox.db');
    // What an earlier version wrote: the whole merged tree, plus app state.
    const blob = { ...DEFAULT_SETTINGS, notify: { ...DEFAULT_SETTINGS.notify, soundsOn: false }, hooksOffered: true, imported: true };
    insertBlob(dbPath, blob);
    const repo = new Repo(openDb(dbPath));
    const backup = path.join(dir, 'settings-before-files.json');
    const s = store();
    movePreferences(repo, s, backup);

    expect(parseJsonc(read()).value).toEqual({ 'notify.soundsOn': false });
    expect(s.get().notify.soundsOn).toBe(false);
    expect(JSON.parse(fs.readFileSync(backup, 'utf8'))).toEqual(blob);
    expect(repo.settings()).toEqual({ hooksOffered: true, imported: true, preferencesMoved: true });

    // A second start: the file is the source of truth, and nothing is written again.
    fs.writeFileSync(file, '{}\n');
    fs.rmSync(backup);
    movePreferences(repo, store(), backup);
    expect(read()).toBe('{}\n');
    expect(fs.existsSync(backup)).toBe(false);
  });

  test('every preference set to a non-default value moves, and app state stays in the database', () => {
    const changed: Settings = {
      notify: {
        delivery: { blocked: 'off', 'went-ahead': 'badge', update: 'off', reminder: 'badge', failed: 'panel', machine: 'off', 'turn-finished': 'panel+sound', 'not-sent': 'badge', info: 'panel' },
        reminderEveryMin: 15,
        reminderMax: 5,
        quiet: { on: true, from: '22:00', to: '07:30', days: ['mon'], allow: ['blocked'] },
        schedules: [{ name: 'Evenings', on: true, days: [], from: '18:00', to: '08:00', allow: [] }],
        snoozes: [{ agent: 'docs-site', until: '2026-12-03T17:30:00-05:00' }],
        agents: { 'infra-plan': { 'turn-finished': 'badge' } },
        soundsOn: false,
        stackAfterSec: 0
      },
      retentionDays: 30,
      classifier: { provider: 'bedrock', region: 'eu-west-1', profile: 'work', baseUrl: 'http://localhost:9999', gatewayModel: 'gw-model', model: 'qwen3:8b', keepAlive: '2h', setupDismissed: true },
      claude: { insights: { model: 'gemma3:4b' } },
      summary: { model: 'llama3.2' },
      hosts: { devbox: false, buildbox: true },
      launchAtLogin: false,
      cli: { installed: true, shortName: 'sb', aliases: { w: 'waiting' }, allowSend: true },
      launch: { settingsFile: '/x/.claude/settings.og.json' },
      home: { view: 'home', sortOrder: 'newest' },
      view: { default: 'focus' },
      sidebar: { visible: false },
      terminal: { app: 'terminal' },
      status: { prompt: 'Status, briefly?', reuseWithinMin: 10 },
      send: { autoResend: 3 },
      appearance: { palette: 'paper', mode: 'dark', markFollowsAccent: false, customPalettes: [{ id: 'custom:test', name: 'Test', basedOn: 'slate', light: {}, dark: {}, overrides: { light: [], dark: [] } }] },
      beta: { cafe: true, cafeTheme: 'custom-theme', cafeArchivedShown: 3, cafeSounds: false, cafePlayer: { model: 'male-a', colours: { hair: '#000000' }, accessories: ['glasses'], wheelchair: true }, cafePoints: false },
      setup: { checkUpdates: false, autoUpdateClaude: false },
      hooksOffered: true,
      setupOffered: true,
      imported: true,
      homeSeenAt: 7_000
    };
    // The fixture must cover every setting: a setting added later without a value here fails this test.
    const flat = toFlat(changed);
    const defaults = toFlat(DEFAULT_SETTINGS);
    for (const spec of BUILTIN_SETTINGS) {
      expect(flat[spec.id], spec.id).toBeDefined();
      expect(flat[spec.id], spec.id).not.toEqual(defaults[spec.id]);
    }

    const dbPath = path.join(dir, 'inbox.db');
    insertBlob(dbPath, changed);
    const repo = new Repo(openDb(dbPath));
    const s = store();
    movePreferences(repo, s, path.join(dir, 'settings-before-files.json'));

    const { setupDismissed, ...prefs } = changed.classifier;
    const { hooksOffered, setupOffered, imported, homeSeenAt, ...rest } = changed;
    expect(s.get()).toEqual({ ...rest, classifier: prefs });
    expect(s.problems()).toEqual([]);
    expect(repo.settings()).toEqual({ hooksOffered, setupOffered, imported, homeSeenAt, classifier: { setupDismissed }, preferencesMoved: true });
    // And a fresh start reads them all back from the file.
    expect(store().get()).toEqual({ ...rest, classifier: prefs });
  });

  test('an existing install keeps its provider (spec 6.4.1); a new one, with no row, writes nothing', () => {
    const oldDb = path.join(dir, 'old.db');
    insertBlob(oldDb, { ...DEFAULT_SETTINGS, classifier: { provider: 'bedrock' }, imported: true });
    const s = store();
    movePreferences(new Repo(openDb(oldDb)), s, path.join(dir, 'backup-old.json'));
    expect(s.get().classifier).toEqual({ provider: 'bedrock' });

    fs.rmSync(file);
    const fresh = new Repo(openDb(path.join(dir, 'new.db')));
    const s2 = store();
    movePreferences(fresh, s2, path.join(dir, 'backup-new.json'));
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'backup-new.json'))).toBe(false);
    expect(s2.get().classifier).toEqual({}); // no provider: chosen by what's available (asks/auto-provider.ts)
    expect(fresh.settings()).toEqual({ preferencesMoved: true });
  });

  test('a settings.json that won\'t take the move leaves the database as it was, to try again next start', () => {
    const dbPath = path.join(dir, 'inbox.db');
    const blob = { ...DEFAULT_SETTINGS, retentionDays: 30, imported: true };
    insertBlob(dbPath, blob);
    const repo = new Repo(openDb(dbPath));
    write('{ broken');
    expect(() => movePreferences(repo, store(), path.join(dir, 'settings-before-files.json'))).toThrow();
    expect(repo.settings()).toEqual({ imported: true });
    expect(repo.settingsBlob()).toEqual(blob);

    write('{}');
    const s = store();
    movePreferences(repo, s, path.join(dir, 'settings-before-files.json'));
    expect(s.get().retentionDays).toBe(30);
  });
});
