// Every setting in the registry has a test that proves it does what it says (settings audit,
// docs/checklists/2026-11-24-settings-audit.md). A new entry in BUILTIN_SETTINGS fails here until its test is listed.
// No mocks: it reads the test files named below.
import { expect, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_SETTINGS } from '../../../src/main/config/schema';

const ROOT = path.resolve(__dirname, '../../..');
const DELIVERY = ['tests/unit/notify/policy.test.ts :: decides how that event is delivered, whatever it is set to', 'tests/unit/notify/panels.test.ts :: badge and off deliveries create no window and play nothing'];
const CLI_LIVE = 'tests/integration/cli-install.int.test.ts :: cli.installed, set in All settings or by hand in settings.json, installs and uninstalls the command';

/** Setting id -> "file :: words from the title of a test that proves its effect". */
const EFFECT_TESTS: Record<string, string[]> = {
  'notify.delivery.blocked': DELIVERY,
  'notify.delivery.went-ahead': DELIVERY,
  'notify.delivery.update': DELIVERY,
  'notify.delivery.reminder': DELIVERY,
  'notify.delivery.failed': DELIVERY,
  'notify.delivery.machine': DELIVERY,
  'notify.delivery.turn-finished': [...DELIVERY, 'tests/e2e/panels.spec.ts :: badge only counts on the Dock icon while the window is away'],
  'notify.delivery.not-sent': [...DELIVERY, 'tests/unit/core.test.ts :: 0 resends: given up at once, with a not-sent notification'],
  'notify.delivery.info': DELIVERY,
  'notify.quiet.days': ['tests/unit/notify/rules.test.ts :: notify.quiet.days and notify.quiet.allow'],
  'notify.quiet.allow': ['tests/unit/notify/rules.test.ts :: notify.quiet.days and notify.quiet.allow'],
  'notify.schedules': ['tests/unit/notify/rules.test.ts :: notify.schedules: a schedule that covers now is badge only'],
  'notify.snoozes': ['tests/unit/notify/rules.test.ts :: a snooze for everything makes every type badge only'],
  'notify.agents': ['tests/unit/notify/rules.test.ts :: an agent override beats the global delivery'],
  'notify.reminderEveryMin': ['tests/unit/notify/reminders.test.ts :: notify.reminderEveryMin and notify.reminderMax'],
  'notify.reminderMax': ['tests/unit/notify/reminders.test.ts :: notify.reminderEveryMin and notify.reminderMax'],
  'notify.quiet.on': ['tests/unit/notify/policy.test.ts :: returns badge during quiet hours at 23:00'],
  'notify.quiet.from': ['tests/unit/notify/policy.test.ts :: notify.quiet.from and notify.quiet.to set the window'],
  'notify.quiet.to': ['tests/unit/notify/policy.test.ts :: notify.quiet.from and notify.quiet.to set the window'],
  'notify.stackAfterSec': [
    'tests/unit/notify/panels-stack.test.ts :: notify.stackAfterSec: 0 stacks at once',
    'tests/e2e/panels.spec.ts :: after notify.stackAfterSec, panels that stay go into one deck'
  ],
  'notify.soundsOn': ['tests/unit/notify/panels.test.ts :: sounds off (the menu bar switch) keeps the panel and drops the sound', 'tests/unit/tray.test.ts :: Mute sounds is a checkbox'],
  retentionDays: ['tests/unit/core.test.ts :: a changed retentionDays is the one the next prune uses'],
  'classifier.provider': [
    'tests/unit/asks/classifier.test.ts :: reads the settings on each call, so a new provider or model applies at once',
    'tests/unit/asks/auto-provider.test.ts :: fills in the picked provider only when none is set',
    'tests/unit/core.test.ts :: the automatic provider fills in an unset one'
  ],
  'classifier.region': ['tests/unit/asks/classifier.test.ts :: falls back to Settings.classifier, then us-west-2'],
  'classifier.profile': ['tests/unit/asks/classifier.test.ts :: falls back to Settings.classifier, then us-west-2', 'tests/unit/asks/classifier.test.ts :: a saved key wins over any profile'],
  'classifier.baseUrl': ['tests/unit/asks/classifier.test.ts :: the gateway client goes to the base URL'],
  'classifier.gatewayModel': ['tests/unit/asks/classifier.test.ts :: asks for its own model, with JSON in the system prompt', 'tests/integration/openai-gateway.int.test.ts :: the classifier answers through the gateway with its own client, key and model'],
  'classifier.model': ['tests/unit/asks/classifier.test.ts :: reads the settings on each call, so a new provider or model applies at once'],
  'classifier.keepAlive': [
    'tests/unit/asks/classifier.test.ts :: classifier.keepAlive goes with each call (30m unset); a value Ollama would refuse, or -1, is 30m',
    'tests/integration/classifier-ollama.int.test.ts :: warm() loads a cold model with keep_alive'
  ],
  'summary.model': ['tests/unit/summary.test.ts :: asks summary.model when set', "tests/unit/summary.test.ts :: asks the gateway's model, or summary.model in its place"],
  'claude.insights.model': ['tests/unit/claude-settings/model.test.ts :: takes the setting, then the local ask-detection model, then qwen3, else none'],
  hosts: [
    'tests/unit/core.machines.test.ts :: turning hosts on and off applies without a restart',
    'tests/unit/core.machines.test.ts :: a host turned off in settings.json by hand stops at once',
    'tests/integration/remote.int.test.ts :: a host turned off in Settings drops its ssh connection, and nothing connects to it again'
  ],
  'send.autoResend': [
    'tests/unit/send/resend.test.ts :: the count comes from the setting',
    'tests/unit/core.test.ts :: 0 resends: given up at once',
    'tests/e2e/resend.spec.ts :: retries used up: Still not sent, Send again'
  ],
  launchAtLogin: ['tests/unit/tray.test.ts :: the first Snapshot registers the setting, a change applies it'],
  'launch.settingsFile': ['tests/e2e/new-session.spec.ts :: picking one adds --settings to the preview and the launch, and is remembered'],
  'cli.installed': [CLI_LIVE],
  'cli.shortName': [CLI_LIVE, 'tests/e2e/cli-install.spec.ts :: a taken short name says what it is'],
  'cli.aliases': ['tests/integration/cli.int.test.ts :: cli.aliases runs a user alias'],
  'cli.allowSend': ['tests/integration/cli.int.test.ts :: cli.allowSend on lets agent.send through', 'tests/unit/commands/registry.test.ts :: blocks agents.send from the CLI unless cli.allowSend is true'],
  'home.view': ['tests/e2e/home-shell.spec.ts :: launch opens the remembered view'],
  'view.default': ['tests/e2e/home-shell.spec.ts :: view.default picks the launch view'],
  'home.sortOrder': ['tests/e2e/home-feed.spec.ts :: the sort toggle reverses Earlier today and is kept across a reload'],
  'sidebar.visible': ['tests/e2e/sidebar-collapse.spec.ts :: sidebar.visible false opens with the sidebar hidden'],
  'status.prompt': ['tests/unit/core.status.test.ts :: status.prompt is what Ask for status types; empty or whitespace types the default'],
  'status.reuseWithinMin': ['tests/unit/core.status.test.ts :: status.reuseWithinMin: an update under it is shown instead, one over it asks again, and 0 turns it off'],
  'terminal.app': ['tests/unit/core.test.ts :: an explicit terminal.app, pick Terminal', 'tests/unit/core.test.ts :: an explicit ghostty wins'],
  'appearance.palette': ['tests/e2e/appearance.spec.ts :: palette and mode switch live, without a reload'],
  'appearance.mode': ['tests/e2e/appearance.spec.ts :: palette and mode switch live, without a reload'],
  'appearance.markFollowsAccent': ['tests/e2e/appearance.spec.ts :: the mark follows the accent, and stays teal when switched off'],
  'appearance.customPalettes': ['tests/unit/appearance.test.ts :: custom id in list'],
  // Setup's checklist (setup plan T3) reads it before each lookup of the latest versions.
  'setup.checkUpdates': ['tests/unit/setup/checklist.test.ts :: setup.checkUpdates off: no lookups of the latest versions'],
  'setup.autoUpdateClaude': ['tests/unit/setup/checklist.test.ts :: setup.autoUpdateClaude off: never by itself'],
  'beta.cafe': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafeTheme': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafeArchivedShown': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafeSounds': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafePlayer.model': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafePlayer.colours': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafePlayer.accessories': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafePlayer.wheelchair': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)'],
  'beta.cafePoints': ['tests/unit/config/schema.test.ts :: the Beta settings (cafe spec 3.1)']
};

test('every setting in the registry lists a test that proves its effect, and nothing else is listed', () => {
  expect(Object.keys(EFFECT_TESTS).sort()).toEqual(BUILTIN_SETTINGS.map((s) => s.id).sort());
});

test('each listed test exists: its file holds a test with those words in its title', () => {
  const missing = Object.entries(EFFECT_TESTS).flatMap(([id, refs]) =>
    refs.filter((ref) => {
      const [file, words] = ref.split(' :: ') as [string, string];
      const p = path.join(ROOT, file);
      return !words || !fs.existsSync(p) || !fs.readFileSync(p, 'utf8').includes(words);
    }).map((ref) => `${id}: ${ref}`)
  );
  expect(missing).toEqual([]);
});
