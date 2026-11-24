// The JSON Schemas for Switchboard's own settings.json and keybindings.json, made from the settings registry and the
// command registry, and the copies shipped in resources/schemas (for the editor offline and for schemastore.org).
// UPDATE_SCHEMAS=1 npx vitest run tests/unit/config/json-schemas.test.ts rewrites the shipped copies.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { BUILTIN_SETTINGS, configTextError, fromFlat, keybindingsJsonSchema, SCHEMA_URL, settingsJsonSchema } from '../../../src/main/config/schema';
import { CommandRegistry } from '../../../src/main/commands/registry';
import { registerBuiltins } from '../../../src/main/commands/builtins';
import { registerClaudeCommands } from '../../../src/main/commands/claude';
import { registerHomeCommands } from '../../../src/main/commands/home';
import type { CoreApi } from '../../../src/shared/ipc';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const RES = path.resolve(import.meta.dirname, '../../../resources/schemas');

/** Every built-in command, search included: the shipped schema lists them all. */
function allCommands() {
  const before = process.env.SWITCHBOARD_SEARCH;
  process.env.SWITCHBOARD_SEARCH = '1';
  try {
    const reg = new CommandRegistry(() => {});
    registerBuiltins(reg, {} as CoreApi, { focusWindow() {}, toWindow() {} });
    registerClaudeCommands(reg);
    registerHomeCommands(reg);
    // Core's own (core.ts), registered with handlers that need a running Core.
    reg.register({ id: 'app.installCommand', title: 'App: Install the switchboard Command', category: 'App', runsIn: 'main' });
    reg.register({ id: 'app.uninstallCommand', title: 'App: Uninstall the switchboard Command', category: 'App', runsIn: 'main' });
    return reg.list();
  } finally {
    if (before === undefined) delete process.env.SWITCHBOARD_SEARCH;
    else process.env.SWITCHBOARD_SEARCH = before;
  }
}

describe('settingsJsonSchema', () => {
  const s = settingsJsonSchema(BUILTIN_SETTINGS) as Json;

  test('is draft-07 with its schemastore id, an object with one property per setting', () => {
    expect(s.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(s.$id).toBe(SCHEMA_URL.settings);
    expect(s.type).toBe('object');
    for (const spec of BUILTIN_SETTINGS) expect(s.properties[spec.id], spec.id).toBeDefined();
    expect(Object.keys(s.properties).filter((k) => k !== '$schema')).toHaveLength(BUILTIN_SETTINGS.length);
  });

  test('each property has its JSON type, description, enum and default', () => {
    expect(s.properties['notify.soundsOn']).toMatchObject({ type: 'boolean', default: true, description: 'Play sounds.' });
    expect(s.properties['classifier.provider']).toMatchObject({ type: 'string', enum: ['ollama', 'bedrock', 'gateway', 'anthropic', 'off'], default: 'ollama' });
    expect(s.properties['notify.reminderEveryMin']).toMatchObject({ type: 'number', enum: [15, 30, 60] });
    expect(s.properties.retentionDays).toMatchObject({ type: 'number', default: 365 });
    expect(s.properties.hosts).toMatchObject({ type: 'object', additionalProperties: { type: 'boolean' } });
    expect(s.properties['cli.aliases']).toMatchObject({ type: 'object', additionalProperties: { type: 'string' } });
    expect(s.properties['appearance.customPalettes']).toMatchObject({ type: 'array', items: { type: 'object' } });
    // Unset until set: no default to suggest.
    expect(s.properties['classifier.gatewayModel']).not.toHaveProperty('default');
  });

  test('every enum value has a description, shown in completions; a coming-soon value says so', () => {
    for (const spec of BUILTIN_SETTINGS.filter((x) => x.type === 'enum')) {
      const d = s.properties[spec.id].markdownEnumDescriptions;
      expect(d, spec.id).toHaveLength(spec.enum!.length);
      for (const t of d) expect(t, spec.id).toMatch(/\S/);
    }
    const p = s.properties['classifier.provider'];
    expect(p.markdownEnumDescriptions[p.enum.indexOf('anthropic')]).toMatch(/Coming soon — rules only for now/);
    expect(p.markdownEnumDescriptions[p.enum.indexOf('ollama')]).not.toMatch(/Coming soon/);
  });

  test('an unknown key is no schema error (SettingsStore warns about it), and "$schema" is a known key', () => {
    expect(s.additionalProperties).toBe(true);
    expect(s.properties.$schema).toMatchObject({ type: 'string' });
  });
});

describe('keybindingsJsonSchema', () => {
  const k = keybindingsJsonSchema([{ id: 'app.showCommands', title: 'Show All Commands', category: 'App', runsIn: 'renderer' }]) as Json;

  test('is a list of { key, command, when?, args? } with key and command required', () => {
    expect(k.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(k.$id).toBe(SCHEMA_URL.keybindings);
    expect(k.type).toBe('array');
    expect(k.items.required).toEqual(['key', 'command']);
    expect(Object.keys(k.items.properties)).toEqual(['key', 'command', 'when', 'args']);
  });

  test('command offers each id, and "-" + id to remove a default, each described by its title', () => {
    const c = k.items.properties.command;
    expect(c.enum).toEqual(['app.showCommands', '-app.showCommands']);
    expect(c.enumDescriptions).toEqual(['App: Show All Commands', 'Removes the default App: Show All Commands binding']);
  });
});

describe('the shipped copies in resources/schemas', () => {
  const check = (name: string, schema: object) => {
    const file = path.join(RES, name), text = JSON.stringify(schema, null, 2) + '\n';
    if (process.env.UPDATE_SCHEMAS === '1') fs.writeFileSync(file, text);
    expect(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', `${name} is stale: rerun with UPDATE_SCHEMAS=1`).toBe(text);
  };
  test('switchboard-settings.json is what the registry makes', () => check('switchboard-settings.json', settingsJsonSchema(BUILTIN_SETTINGS)));
  test('switchboard-keybindings.json is what the built-in commands make', () => check('switchboard-keybindings.json', keybindingsJsonSchema(allCommands())));
});

describe('configTextError', () => {
  test('a syntax error is refused with its line', () => {
    expect(configTextError('settings', '{\n  "notify.soundsOn": \n}')).toMatch(/^settings\.json has an error on line 3: .+\. Nothing was saved\.$/);
  });
  test('comments and trailing commas are fine; so is an empty file', () => {
    expect(configTextError('settings', '{\n  // mine\n  "notify.soundsOn": false,\n}')).toBeNull();
    expect(configTextError('keybindings', '[\n  { "key": "cmd+k", "command": "app.showCommands" }, // mine\n]')).toBeNull();
    expect(configTextError('settings', '')).toBeNull();
  });
  test('the wrong shape is refused', () => {
    expect(configTextError('settings', '[]')).toMatch(/settings\.json should hold an object/);
    expect(configTextError('keybindings', '{}')).toMatch(/keybindings\.json should hold a list/);
  });
});

test('"$schema" in settings.json is no unknown setting', () => {
  expect(fromFlat({ $schema: SCHEMA_URL.settings }, BUILTIN_SETTINGS).warnings).toEqual([]);
});
