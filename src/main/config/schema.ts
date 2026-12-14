// The settings in settings.json (spec 5.4): flat dotted ids that mirror the Settings tree. App state
// (hooksOffered, setupOffered, imported, classifier.setupDismissed, homeSeenAt) isn't here: the database keeps it (store/repo.ts).

import type { DeepPartial, Settings } from '../../shared/types';
import type { CommandInfo } from '../../shared/commands';
import { DEFAULT_SETTINGS } from '../../shared/defaults';
import { parseJsonc } from './jsonc';

export interface SettingSpec {
  id: string;
  type: 'boolean' | 'string' | 'number' | 'enum' | 'map' | 'list';
  /** Undefined for a setting that is unset until the user or the app sets it. */
  default: unknown;
  description: string;
  category: string;
  /** For 'enum': its values. Numbers for the reminder settings, strings otherwise. */
  enum?: readonly (string | number)[];
  /** For 'enum': what each value means, in the same order (completions in the JSON editor show it). */
  enumDescriptions?: string[];
  /** More JSON Schema for settings.json's schema, such as a map's value type. */
  json?: object;
  /** For 'number': the smallest and largest value it takes. */
  min?: number;
  max?: number;
}

export const valueAt = (o: unknown, id: string): unknown =>
  id.split('.').reduce<unknown>((v, k) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);

function setAt(o: Record<string, unknown>, id: string, v: unknown): void {
  const keys = id.split('.');
  const last = keys.pop() as string;
  for (const k of keys) o = (o[k] ??= {}) as Record<string, unknown>;
  o[last] = v;
}

const DELIVERY: Values = [
  ['panel+sound', 'A panel on screen and a sound.'], ['panel', 'A panel on screen, no sound.'],
  ['badge', 'Badge only: a count on the Dock icon, no panel or sound.'], ['off', 'Not told.']
];
const delivery = (event: string, what: string): SettingSpec =>
  spec(`notify.delivery.${event}`, 'enum', 'Notifications', `How you're told ${what}: panel and sound, panel, badge (a count on the Dock icon) or off.`, DELIVERY);

const EVENTS = ['blocked', 'went-ahead', 'update', 'reminder', 'failed', 'machine', 'turn-finished', 'not-sent', 'info'] as const;
const DAY = { enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] };
const EVENT = { enum: EVENTS };
const HHMM = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' };
const SCHEDULE = {
  type: 'object', required: ['on', 'from', 'to'],
  properties: { name: { type: 'string' }, on: { type: 'boolean' }, days: { type: 'array', items: DAY }, from: HHMM, to: HHMM, allow: { type: 'array', items: EVENT } }
};
const SNOOZE = {
  type: 'object', required: ['until'],
  properties: { until: { type: 'string', description: 'An ISO time, such as 2026-12-03T17:30:00-05:00.' }, agent: { type: 'string' }, session: { type: 'string' }, types: { type: 'array', items: EVENT } }
};

/** An enum's values, each with what it means. */
type Values = readonly (readonly [string | number, string])[];
const SOON = 'Coming soon — rules only for now.';

/** The default comes from DEFAULT_SETTINGS, so the two can't disagree. */
function spec(id: string, type: SettingSpec['type'], category: string, description: string, values?: Values, json?: object): SettingSpec {
  const e = values && { enum: values.map(([v]) => v), enumDescriptions: values.map(([, d]) => d) };
  return { id, type, default: valueAt(DEFAULT_SETTINGS, id), description, category, ...e, ...(json && { json }) };
}

export const BUILTIN_SETTINGS: SettingSpec[] = [
  delivery('blocked', 'when an agent is waiting on you'),
  delivery('went-ahead', 'when an agent went ahead without an answer'),
  delivery('update', 'when an agent you asked about posts an update'),
  delivery('reminder', 'again about a question still open'),
  delivery('failed', 'when an agent fails'),
  delivery('machine', 'when a machine goes offline or needs a sign-in'),
  delivery('turn-finished', 'when an agent finishes its turn'),
  delivery('not-sent', "when a message you sent wasn't typed in, its resends (send.autoResend) used up"),
  delivery('info', 'about a turn or message with nothing to act on: progress, an FYI'),
  spec('notify.reminderEveryMin', 'enum', 'Notifications', 'Minutes between reminders about an open question.', [[15, 'Every 15 minutes.'], [30, 'Every 30 minutes.'], [60, 'Every hour.']]),
  spec('notify.reminderMax', 'enum', 'Notifications', 'Reminders about one question, at most.', [[1, 'One reminder.'], [3, 'Up to 3 reminders.'], [5, 'Up to 5 reminders.']]),
  spec('notify.quiet.on', 'boolean', 'Notifications', 'Hold sounds and panels during quiet hours.'),
  spec('notify.quiet.from', 'string', 'Notifications', 'When quiet hours start, as HH:MM.'),
  spec('notify.quiet.to', 'string', 'Notifications', 'When quiet hours end, as HH:MM.'),
  spec('notify.quiet.days', 'list', 'Notifications', 'The days quiet hours start on: mon to sun. Empty is every day.', undefined, { items: DAY }),
  spec('notify.quiet.allow', 'list', 'Notifications', 'Notifications still shown during quiet hours, such as blocked. Otherwise a blocked ask waits for its panel until they end.', undefined, { items: EVENT }),
  spec('notify.schedules', 'list', 'Notifications',
    'More quiet windows, after quiet hours: each makes panels and sounds badge only from `from` to `to` on the days it starts on, except the events in `allow`.', undefined, { items: SCHEDULE }),
  spec('notify.snoozes', 'list', 'Notifications',
    'Snoozed notifications: badge only until `until`, for one agent, one session or all, and for some types or all. Ended ones are ignored.', undefined, { items: SNOOZE }),
  spec('notify.agents', 'map', 'Notifications', 'Per agent (a session name): how each event differs from notify.delivery.', undefined, {
    additionalProperties: { type: 'object', properties: Object.fromEntries(EVENTS.map((e) => [e, { enum: DELIVERY.map(([v]) => v) }])), additionalProperties: false }
  }),
  spec('notify.soundsOn', 'boolean', 'Notifications', 'Play sounds.'),
  {
    ...spec('notify.stackAfterSec', 'number', 'Notifications',
      'Seconds a notification that stays keeps its place before it moves into the deck at the bottom-right of the screen: the newest card on top, the others stacked behind it. 0 stacks it at once.'),
    min: 0, max: 3600
  },
  spec('retentionDays', 'number', 'Storage', 'Days to keep the threads of inactive sessions. Checked at launch and once a day.'),
  // 'anthropic' (the Anthropic API) is coming soon: it stays valid so a file naming it reads cleanly, and means rules only.
  // Unset by default: chosen by what's available (asks/auto-provider.ts), and any choice is written to the file.
  spec('classifier.provider', 'enum', 'Model settings', 'Which model reads agent messages for questions. Unset, the first available of ollama, gateway and bedrock, else off.', [
    ['ollama', 'A local model through Ollama (classifier.model).'], ['gateway', 'An OpenAI-compatible server (classifier.baseUrl, classifier.gatewayModel).'],
    ['bedrock', 'Claude on Amazon Bedrock (classifier.region, classifier.profile or a saved key).'], ['anthropic', `The Anthropic API. ${SOON}`],
    ['off', 'No model: rules alone find questions.']
  ]),
  spec('classifier.region', 'string', 'Model settings', "The AWS region for Bedrock, when Claude Code's settings.json env sets no AWS_REGION; unset is us-west-2."),
  spec('classifier.profile', 'string', 'Model settings', "The AWS profile for Bedrock without a Bedrock API key, when Claude Code's settings.json env sets no AWS_PROFILE."),
  spec('classifier.baseUrl', 'string', 'Model settings', 'The OpenAI-compatible gateway, http or https, such as https://gateway.example.com/v1.'),
  spec('classifier.gatewayModel', 'string', 'Model settings', 'The model the OpenAI-compatible gateway is asked for.'),
  spec('classifier.model', 'string', 'Model settings', 'The Ollama model, as Ollama names it.'),
  spec('classifier.keepAlive', 'string', 'Model settings', 'How long Ollama keeps the local model loaded after a call: 30m, 2h, or seconds. Unset, or a value Ollama would refuse, is 30m. Never for good: a large model held all day can run a Mac out of memory.'),
  spec('summary.model', 'string', 'Model settings', "The model Summarize asks, on the provider above. Empty: the ask-detection model (classifier.model or classifier.gatewayModel; Haiku on Bedrock)."),
  spec('claude.insights.model', 'string', 'Claude settings', "The local Ollama model that groups permission insights. Empty: the ask-detection model if it's local, else qwen3."),
  spec('hosts', 'map', 'Machines', 'Remote machines from ~/.ssh/config: host -> whether it is on.', undefined, { additionalProperties: { type: 'boolean' } }),
  spec('launchAtLogin', 'boolean', 'General', 'Open Switchboard when you log in.'),
  spec('send.autoResend', 'enum', 'General',
    "How many times a message held because Claude's input box isn't showing (a menu is up, or the screen isn't ready) is resent on its own, each time once the box is back. Then it waits in the composer with Send again, and you're notified (notify.delivery.not-sent). 0 never resends.",
    [[0, 'Never: it waits for you to send it again.'], [1, 'Once.'], [2, 'Up to 2 times.'], [3, 'Up to 3 times.'], [4, 'Up to 4 times.'], [5, 'Up to 5 times.']]),
  spec('launch.settingsFile', 'string', 'New session', "The ~/.claude settings file new sessions on this Mac add with --settings; empty for settings.json alone."),
  spec('cli.installed', 'boolean', 'Terminal command', 'Whether the switchboard command is installed: off removes it, on installs it again.'),
  spec('cli.shortName', 'string', 'Terminal command', 'A shorter name for the switchboard command.'),
  spec('cli.aliases', 'map', 'Terminal command', 'Short names for subcommands: alias -> subcommand.', undefined, { additionalProperties: { type: 'string' } }),
  spec('cli.allowSend', 'boolean', 'Terminal command', 'Let the switchboard command send text to agents.'),
  spec('home.view', 'enum', 'Home', 'The last of Home or Overview you used; switching views sets it. Launch opens it while view.default is last.', [['home', 'Home: the feed.'], ['overview', 'Overview: the feed with its four tiles.']]),
  spec('home.sortOrder', 'enum', 'Home', 'Time order within each group of the home feed. Blocked asks always lead Needs you.', [['oldest', 'Oldest first.'], ['newest', 'Newest first.']]),
  spec('view.default', 'enum', 'General', 'The view the app opens on. last opens home.view, the last of Home or Overview you used.', [
    ['last', 'Home or Overview, whichever you used last (home.view).'], ['home', 'Home: the feed.'], ['overview', 'Overview: the feed with its four tiles.'],
    ['focus', 'Focus: one waiting question at a time.']
  ]),
  spec('sidebar.visible', 'boolean', 'View', 'Show the sidebar. ⌘B shows or hides it.'),
  spec('terminal.app', 'enum', 'General', 'Where Show in terminal opens a live session no window shows: auto is iTerm when installed, then Ghostty, else Terminal.', [
    ['auto', 'iTerm when installed, then Ghostty, else Terminal.'], ['iterm', 'iTerm.'], ['ghostty', 'Ghostty.'], ['terminal', "macOS's Terminal."]
  ]),
  // Spec 5.8's words.
  spec('status.prompt', 'string', 'Status', 'What Ask for status types. Empty or whitespace sends the default.'),
  {
    ...spec('status.reuseWithinMin', 'number', 'Status', 'Minutes after a status update during which Ask for status shows that update instead of asking again. 0 turns it off.'),
    min: 0, max: 120
  },
  spec('appearance.palette', 'string', 'Appearance', 'The colour palette: switchboard, paper, slate, contrast, solar, forest, dusk, graphite, rose, ocean, or a custom palette\'s id.'),
  spec('appearance.mode', 'enum', 'Appearance', 'Light, dark, or match the macOS appearance.', [['system', 'Match the macOS appearance.'], ['light', 'Always light.'], ['dark', 'Always dark.']]),
  spec('appearance.markFollowsAccent', 'boolean', 'Appearance', 'The logo mark in the title bar, the Dock and notification panels takes the palette\'s accent.'),
  spec('appearance.customPalettes', 'list', 'Appearance', 'Palettes made in Settings → Appearance.', undefined, {
    items: { type: 'object', required: ['id', 'name', 'basedOn'], properties: { id: { type: 'string' }, name: { type: 'string' }, basedOn: { type: 'string' } } }
  }),
  spec('setup.checkUpdates', 'boolean', 'Setup', 'Look for newer versions of tmux, herdr, gh, Ollama, its model and Claude Code. Only Claude Code updates on its own (setup.autoUpdateClaude).'),
  spec('setup.autoUpdateClaude', 'boolean', 'Setup', "Run Claude Code's own `claude update` in the background when a newer Claude Code is out. Needs setup.checkUpdates."),
  spec('beta.cafe', 'boolean', 'Beta', 'Show The Café: a fourth view (⌘4), a little 3D game where agents are characters in a coffeehouse. Beta: it may change or go away.'),
  spec('beta.cafeTheme', 'string', 'Beta', "The Café's scene: corner-cafe. An unknown id uses corner-cafe."),
  { ...spec('beta.cafeArchivedShown', 'number', 'Beta', 'How many archived agents stand outside the Café window, the most recently archived first. 0 hides them.'), min: 0, max: 10 },
  spec('beta.cafeSounds', 'boolean', 'Beta', "The Café's sounds: the door, the line, thank-yous and dialogue. Off by default; the Sounds pill turns them on and off."),
  spec('beta.cafePlayer.model', 'string', 'Beta', "Your character in the Café: a model from the scene's cast. Empty uses the scene's own."),
  spec('beta.cafePlayer.colours', 'map', 'Beta', "Your character's colours, by part (skin, hair, top, …), as #rrggbb.", undefined,
    { additionalProperties: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } }),
  spec('beta.cafePlayer.accessories', 'list', 'Beta', "Your character's accessories: glasses, sunglasses, hearing (a hearing aid). Empty for none.", undefined,
    { items: { enum: ['glasses', 'sunglasses', 'hearing'] }, uniqueItems: true }),
  spec('beta.cafePlayer.wheelchair', 'boolean', 'Beta', 'Your character uses a wheelchair, with its own sit and move clips.'),
  spec('beta.cafePoints', 'boolean', 'Beta', "The Café's points and levels: a daily tally of your answers, badges and levels. Off hides them and stops counting; what was counted stays.")
];

/** Each setting's value in `s`, by id; unset ones are left out. */
export function toFlat(s: DeepPartial<Settings>, specs: SettingSpec[] = BUILTIN_SETTINGS): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const { id } of specs) {
    const v = valueAt(s, id);
    if (v !== undefined) flat[id] = v;
  }
  return flat;
}

const isMap = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v);

export function fits(spec: SettingSpec, v: unknown): boolean {
  switch (spec.type) {
    case 'boolean':
      return typeof v === 'boolean';
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) && v >= (spec.min ?? -Infinity) && v <= (spec.max ?? Infinity);
    case 'enum':
      return (spec.enum ?? []).includes(v as string | number);
    case 'map':
      return isMap(v);
    case 'list':
      return Array.isArray(v);
  }
}

const expected = (s: SettingSpec): string =>
  s.type === 'enum' ? `one of ${(s.enum ?? []).map((e) => JSON.stringify(e)).join(', ')}` : s.type === 'map' ? 'an object' : s.type === 'list' ? 'a list'
    : s.min !== undefined && s.max !== undefined ? `a number from ${s.min} to ${s.max}` : `a ${s.type}`;

/** The Settings tree from flat values, with defaults for the rest. A wrong type or an unknown key is a warning, and ignored. */
export function fromFlat(flat: Record<string, unknown>, specs: SettingSpec[]): { settings: Settings; warnings: string[] } {
  const settings: Record<string, unknown> = {};
  const warnings: string[] = [];
  const byId = new Map(specs.map((s) => [s.id, s]));
  for (const id of Object.keys(flat)) if (!byId.has(id) && id !== '$schema') warnings.push(`Unknown setting "${id}" is ignored.`);
  for (const s of specs) {
    let v = flat[s.id];
    if (v !== undefined && !fits(s, v)) {
      warnings.push(`"${s.id}" should be ${expected(s)}; the default is used.`);
      v = undefined;
    }
    v ??= structuredClone(s.default);
    if (v !== undefined) setAt(settings, s.id, v);
    else {
      // An unset setting still gets the objects the defaults keep it in (`claude.insights`), so Settings' shape holds.
      const parent = s.id.split('.').slice(0, -1).join('.');
      if (parent && valueAt(DEFAULT_SETTINGS, parent) !== undefined) setAt(settings, parent, valueAt(settings, parent) ?? {});
    }
  }
  return { settings: settings as unknown as Settings, warnings };
}

// --- JSON Schemas (draft-07, as schemastore.org hosts them and VS Code reads them) for the two files ---

/** Where schemastore.org would serve them (docs/schemastore/). A file's "$schema" naming one still gets the bundled copy. */
export const SCHEMA_URL = {
  settings: 'https://json.schemastore.org/switchboard-settings.json',
  keybindings: 'https://json.schemastore.org/switchboard-keybindings.json'
} as const;
const DRAFT = 'http://json-schema.org/draft-07/schema#';
const JSON_TYPE = { boolean: 'boolean', string: 'string', number: 'number', map: 'object', list: 'array' } as const;

/** settings.json: one property per setting. Unknown keys aren't schema errors: SettingsStore warns about them. */
export function settingsJsonSchema(specs: SettingSpec[]): object {
  const properties: Record<string, object> = { $schema: { type: 'string', description: 'The JSON Schema for this file.' } };
  for (const s of specs) {
    const type = s.type === 'enum' ? (typeof s.enum?.[0] === 'number' ? 'number' : 'string') : JSON_TYPE[s.type];
    properties[s.id] = {
      type, description: s.description, ...(s.enum && { enum: [...s.enum], markdownEnumDescriptions: s.enumDescriptions }), ...(s.default !== undefined && { default: s.default }),
      ...(s.min !== undefined && { minimum: s.min }), ...(s.max !== undefined && { maximum: s.max }), ...s.json
    };
  }
  return { $schema: DRAFT, $id: SCHEMA_URL.settings, title: 'Switchboard settings.json', type: 'object', properties, additionalProperties: true };
}

const labelOf = (c: CommandInfo): string => (c.title.startsWith(`${c.category}:`) ? c.title : `${c.category}: ${c.title}`);

/** keybindings.json: a list of { key, command, when?, args? }; "-" before a command removes its default binding. */
export function keybindingsJsonSchema(commands: CommandInfo[]): object {
  const command = {
    type: 'string',
    description: 'The command to run. "-" before an id removes its default binding (of this key, if one is given).',
    enum: [...commands.map((c) => c.id), ...commands.map((c) => `-${c.id}`)],
    enumDescriptions: [...commands.map(labelOf), ...commands.map((c) => `Removes the default ${labelOf(c)} binding`)]
  };
  const item = {
    type: 'object',
    required: ['key', 'command'],
    properties: {
      key: { type: 'string', description: 'Modifiers then the key, such as "cmd+shift+p"; a space between the parts of a chord, such as "cmd+k cmd+s".' },
      command,
      when: { type: 'string', description: 'When the binding applies, such as "agentOpen && !textInputFocus".' },
      args: { description: "The command's arguments." }
    },
    defaultSnippets: [{ label: 'New keybinding', body: { key: '$1', command: '$2' } }]
  };
  return { $schema: DRAFT, $id: SCHEMA_URL.keybindings, title: 'Switchboard keybindings.json', type: 'array', items: item };
}

/** Why `text` can't be saved as the file (bad JSONC, or not an object/list), or null when it can. Schema problems don't stop it. */
export function configTextError(kind: 'settings' | 'keybindings', text: string): string | null {
  const name = `${kind}.json`;
  const { value, errors } = parseJsonc(text);
  const [err] = errors;
  if (err) return `${name} has an error on line ${err.line}: ${err.message}. Nothing was saved.`;
  if (value === undefined) return null;
  if (kind === 'keybindings') return Array.isArray(value) ? null : `${name} should hold a list, such as [{ "key": "cmd+k", "command": "app.showCommands" }]. Nothing was saved.`;
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? null : `${name} should hold an object, such as { "notify.soundsOn": false }. Nothing was saved.`;
}
