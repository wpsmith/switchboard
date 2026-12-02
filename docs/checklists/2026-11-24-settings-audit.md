# Settings audit, 2026-11-24

The question: does every setting you can change do what it says? This covers every entry in the registry
(`src/main/config/schema.ts`, shown in All settings and settings.json), the controls on the settings screens,
keybindings.json and the tray menu switches.

A setting is **live** when a change takes effect at once, whether it comes from a settings screen, All settings or
a hand edit to settings.json. App writes and hand edits now go through one path, `Core.settingsChanged`, which
compares the new settings with the last ones it applied. `tests/unit/config/settings-effects.test.ts` lists a test
for each registry id and fails when an entry has none, or when a listed test no longer exists.

## Registry

| Setting | Where read | Takes effect | Test that proves it | Status |
|---|---|---|---|---|
| `notify.delivery.blocked`, `.went-ahead`, `.update`, `.reminder`, `.failed`, `.machine` | `notify/policy.ts` `decide`, via `notify/panels.ts` `deliveryFor` on each notification | live | `notify/policy.test.ts` "notify.delivery.%s decides how that event is delivered" (each event, each value); `notify/panels.test.ts` "badge and off deliveries create no window" | **fixed**: "badge" behaved exactly like "off". It is now a count on the Dock icon, cleared when the window gets focus |
| `notify.delivery.turn-finished` | same | live | same, plus e2e `panels.spec.ts` "badge only counts on the Dock icon while the window is away" | **fixed** (see above; badge only is this event's default) |
| `notify.reminderEveryMin` | `notify/reminders.ts` `dueReminders`, on each poll | live | `notify/reminders.test.ts` "notify.reminderEveryMin and notify.reminderMax" | ok |
| `notify.reminderMax` | same | live | same | ok |
| `notify.quiet.on` | `notify/policy.ts` `decide` | live | `notify/policy.test.ts` "returns badge during quiet hours at 23:00" | ok |
| `notify.quiet.from`, `notify.quiet.to` | same | live | `notify/policy.test.ts` "notify.quiet.from and notify.quiet.to set the window" | ok. A value that isn't HH:MM, typed in All settings or settings.json, means quiet hours never apply |
| `notify.soundsOn` | `notify/panels.ts` `deliveryFor`; tray "Mute sounds" | live | `notify/panels.test.ts` "sounds off (the menu bar switch) keeps the panel and drops the sound"; `tray.test.ts` "Mute sounds is a checkbox" | ok |
| `retentionDays` | `core.ts` prune, at start and once a day | next daily check or relaunch | `core.test.ts` "a changed retentionDays is the one the next prune uses" | **description fixed**: it now says "Checked at launch and once a day". It stays unlive on purpose: a typo such as 3 for 30 would delete threads at once |
| `classifier.provider` | `index.ts` `cfg()`, read on each classify call; `models.check` on change | live | `asks/classifier.test.ts` "reads the settings on each call, so a new provider or model applies at once" | **description fixed**: `anthropic` appears in the dropdown, and the description now says it's coming soon and means rules only |
| `classifier.region` | `asks/classifier.ts` `bedrockAws` | live (the client key includes it) | `asks/classifier.test.ts` "falls back to Settings.classifier, then us-west-2" | **description fixed**: Claude Code's `env.AWS_REGION` wins over it, and the description now says so |
| `classifier.profile` | `asks/classifier.ts` `bedrockAws`, `bedrockAuth` | live | same, plus "a saved key wins over any profile" | **description fixed**: `env.AWS_PROFILE` and a saved Bedrock key both win over it |
| `classifier.baseUrl` | `asks/classifier.ts` `makeClient` | live | `asks/classifier.test.ts` "the gateway client goes to the base URL" (the live gateway check belongs to `gateway-live-test`) | ok |
| `classifier.gatewayModel` | `asks/classifier.ts`, per request | live | `asks/classifier.test.ts` "asks for its own model…"; `openai-gateway.int.test.ts` | ok |
| `classifier.model` | `asks/classifier.ts`, per request; `models/` setup | live | `asks/classifier.test.ts` "reads the settings on each call…" | ok |
| `classifier.keepAlive` | `asks/classifier.ts`, per request and in the warm-up | live | `asks/classifier.test.ts` "classifier.keepAlive goes with each call…" | ok |
| `hosts` | `core.ts` `hostOn`, `applyHosts` | live | `core.machines.test.ts` "turning hosts on and off applies without a restart", "a host turned off in settings.json by hand stops at once"; `remote.int.test.ts` (real sshd, Testcontainers) "a host turned off in Settings drops its ssh connection, and nothing connects to it again" | **fixed**: turning a host off left its ssh master up for 10 minutes (ControlPersist), left its review tunnels open, and calls already in flight (a session poll, a Lavish poll, a probe) started a new master. Now the runner closes: `-O exit`, and nothing more runs on it |
| `launchAtLogin` | `index.ts` tray update, via `tray.ts` `loginItemChange`; installed app only | live | `tray.test.ts` "the first Snapshot registers the setting, a change applies it" | ok. Known ceiling: removing the app from Login Items in System Settings isn't read back |
| `launch.settingsFile` | `renderer/views/new-session.ts` `loadSettings` when the form opens; written when you pick a file | next time the form opens | e2e `new-session.spec.ts` "…picking one adds --settings to the preview and the launch, and is remembered" | ok |
| `cli.installed` | `core.ts` `ensureCli`, `settingsChanged` | live | `cli-install.int.test.ts` "cli.installed, set in All settings or by hand in settings.json, installs and uninstalls the command" | **fixed**: the All settings checkbox (or a hand edit) only flipped the flag. The command stayed installed or uninstalled, and the Install/Uninstall button then said the opposite. It now installs or removes the command, as the buttons do |
| `cli.shortName` | `core.ts` `ensureCli` | live | same test (adds `sbfree124`); e2e `cli-install.spec.ts` "a taken short name says what it is" | ok (it was live from the app; it's also live from a hand edit now) |
| `cli.aliases` | `cli/server.ts`, on each command | live | `cli.int.test.ts` "cli.aliases runs a user alias, and cli.allowSend on lets agent.send through" | ok |
| `cli.allowSend` (capability `agents.send`) | `commands/registry.ts`, on each command | live | same; `commands/registry.test.ts` "blocks agents.send from the CLI unless cli.allowSend is true" | ok |
| `home.view` | `renderer/views/home.ts` `launch()`, from the first Snapshot | relaunch | e2e `home-shell.spec.ts` "launch opens the remembered view" | **description fixed**: it now says "opens in at launch". `all-settings-json` was told about the overlap with its `view.default` |
| `home.sortOrder` | `renderer/home/*`, `homePrefs` | live | e2e `home-feed.spec.ts` "the sort toggle reverses Earlier today and is kept across a reload" | ok |
| `sidebar.visible` | `renderer/views/sidebar.ts` | live | e2e `sidebar-collapse.spec.ts` "the choice survives a relaunch…" | ok |
| `terminal.app` | `core.ts` Show in terminal, `pickApp`, on each use | live | `core.test.ts` "auto without iTerm, and an explicit terminal.app, pick Terminal", "…an explicit ghostty wins" | ok |
| `appearance.palette`, `appearance.mode` | `main/appearance.ts`, `shared/appearance.ts` | live | e2e `appearance.spec.ts` "palette and mode switch live, without a reload" | ok (`palette-build` owns these) |
| `appearance.markFollowsAccent` | same | live | e2e `appearance.spec.ts` "the mark follows the accent…" | ok |
| `appearance.customPalettes` | `shared/appearance.ts` `resolvePalette` | live | `appearance.test.ts` "custom id in list" | ok |

Not in the registry: `classifier.setupDismissed`, `hooksOffered`, `imported` and `homeSeenAt` are app state the
database keeps (`store/repo.ts` `appState`), not settings. "Not now" on the model setup card sets
`setupDismissed`, and the card reads it from the Snapshot (`ask-detection.ts`). Nothing was removed from the
registry: every setting can work, and now does.

## Screens and other controls

| Control | Writes | Status |
|---|---|---|
| Notification settings: event selects, reminders, quiet hours | `notify.*` | ok. The header now says badge only counts on the Dock icon |
| Notification settings: Machines checkboxes | `hosts` | fixed, as above |
| Notification settings: muted sessions' Unmute | session mute (`setMuted`) | ok (`panels.spec.ts` "the session header bell mutes the session") |
| Model settings (`ask-detection.ts`) | `classifier.*`, secrets | ok; the `settings-modal` agent owns the modal fixes |
| All settings (`all-settings.ts`) | any registry id; Reset writes the default | ok. Maps and lists are shown but not edited here, as the page says |
| New session form | `launch.settingsFile` | ok |
| Keyboard shortcuts (`keybindings.ts`), keybindings.json | user entries follow the defaults; `-id` removes; the last match wins; read live by `watchFile` | ok (`config/keybindings.test.ts`, `renderer/keys.test.ts`, e2e `palette.spec.ts` "…press ⌘⇧L, and it is added to keybindings.json") |
| Claude settings, hook setup | Claude Code's own files, not Switchboard settings | out of scope; `settings-modal` owns the modal fixes |
| Tray: Mute sounds | `notify.soundsOn` | ok (`tray.test.ts`) |
| Tray: Install / Uninstall the switchboard command | `cli.installed` and the links | ok (`tray.test.ts`, `cli-install.int.test.ts`) |
