# Switchboard: commands, config files, terminal command and plugins — design

Date: 2026-11-21. Approved by the first user 2026-11-21. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec" below).

## 1. Why

Switchboard will be used by other people, not only its first user. They want to shape it the way VS Code users shape VS Code:
- settings kept in files they can read, edit and share;
- keyboard shortcuts they can rebind;
- a terminal command for starting and querying the app;
- plugins that add to it.

The focus stays on Claude Code. Other agent tools (OpenCode, Codex) may come later as plugins. The first plugins people want are:
- **destinations**, such as posting to Microsoft Teams (which needs WorkIQ);
- **commands and views**, such as opening an agent's pull request or showing its Jira ticket;
- later, **agent sources** for other tools.

## 2. Goals, non-goals, anti-goals

**Goals**
- A **command registry** as the spine. Every action the app can take is a command with an ID and a title. The palette, shortcuts, menus, the terminal and plugins all call commands.
- A **command palette** (⌘⇧P) and **quick open for agents** (⌘P), as in VS Code.
- **Config files:** `settings.json` and `keybindings.json` (JSON with comments). They are read live, validated against a schema, and also editable through the app's screens.
- **The `switchboard` terminal command:**
  - installed automatically and safely;
  - short subcommands such as `new` and `waiting`, a `--command` escape hatch, and a bare folder (`switchboard .`);
  - an optional user-chosen short name for the command itself, such as `sb`, checked for conflicts.
- **Plugins in their own process, with a typed API** (approach A). They are built in three stages:
  1. commands, events and settings;
  2. views;
  3. agent sources.
- A **plugin API package and a sample plugin**, so others can build plugins.

**Non-goals (for now)**
- A plugin marketplace or online gallery. Plugins install from a folder, a `.zip` or a git URL.
- Settings sync across machines.
- Themes as plugins.
- The Teams plugin itself. It gets its own design once stage 1 exists; this design only makes sure stage 1 can support it.
- OpenCode and Codex sources. Stage 3 defines the interface and moves Claude Code behind it, but doesn't build other sources.
- `switchboard send` (typing into an agent from a script). It's the riskiest action, so it waits until someone asks for it.

**Anti-goals: failure even if it works**
- A plugin freezes, crashes or slows down the app, or delays an ask.
- A plugin types into an agent's terminal without the user having allowed it.
- Installing the terminal command overwrites or shadows something the user already has.
- A broken `settings.json` stops the app or silently resets settings.
- Existing users lose their settings in the move to files.

## 3. Constraints and facts found

- **Settings today** are one JSON blob in the SQLite `settings` table (`Settings` in `src/shared/types.ts`):
  - preferences: notifications, quiet hours, retention, classifier, hosts, launch at login;
  - app state: `hooksOffered`, `imported`.
  - They are changed only through `updateSettings` from the app's screens.
- **Startup:** the app already holds Electron's single-instance lock (`src/main/index.ts`). `second-instance` only shows the window and ignores argv.
- **A local socket server** already exists for the Claude Code hook (`src/main/notify/hook-server.ts`).
- **No keyboard shortcut system** and no application menu yet; there is a tray menu. G5 (removing agents) adds ⌘Z undo and Delete-key confirm, and those become commands here.
- **WorkIQ** is installed on the first user's Mac as a Claude Code plugin (an MCP server under `~/.claude/plugins/cache/work-iq/`), not as a program on PATH. A Teams plugin will need to reach that server, so its requirement check looks for the WorkIQ plugin.
- **Running work:** wave G (local models, updates and installer, panels, removing personal config) and G5 (removing agents) are under way. This design builds on top of them. G1 adds classifier settings; G2 adds the bundle at `/Applications/Switchboard.app` and the updater.
- **Order of work (the builder's call):** stage 1 starts only after wave G (G1–G4) and G5 have merged into `main`. Stage 1 then wraps their handlers in commands: G5's remove, restore and undo, and G1's ask-detection settings. Nothing is stubbed, and G1 and G5 are not re-planned.
- **Platform:** macOS on Apple silicon, Electron 45, TypeScript, no new runtime dependencies unless approved. JSONC parsing is a few dozen lines; write it.

## 4. Approaches considered (plugins)

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Plugins run in one separate background process (Electron `utilityProcess`) and talk to the app through a typed API | The most work, but a plugin can't freeze or crash the app, the API controls what plugins can reach, and it grows to views and agent sources |
| B | Plugins load straight into the app's main process | Simpler, but a bad plugin freezes or crashes the app and can reach everything, including typing into terminals |
| C | Scripts only: the app runs a plugin's script with an event as JSON (like Claude Code hooks) | Works in any language and is easy for Teams, but can't add views or agent sources |

The first user chose A, built in stages.

## 5. Design

### 5.1 The command registry

- **A command** is `{ id, title, category, run(args) → result?, when?, cli?, args? }`.
  - **ID:** `agent.newSession`, `agent.remove`, `agent.undoRemove`, `agent.mute`, `asks.listWaiting`, `asks.markHandled`, `app.checkForUpdates`, `app.installCommand`, `settings.open`, `settings.openJson`, `keybindings.openJson`, `plugins.install`, and so on.
  - **Category:** "Agent", "Asks", "App", "Settings" or "Plugins". The palette shows "Agent: Remove This Agent".
  - **`when`:** a context expression (5.3) saying when it applies.
  - **`cli`:** an optional short name for the terminal (5.6).
  - **`args`:** a small schema for its arguments, used by the terminal command and by keybindings that pass arguments.
- **Registered in main.** The renderer calls `commands.execute(id, args)` over IPC. Built-ins register at startup, and plugins register through the API (5.7).
- **The result** is plain JSON. The palette ignores it, and the terminal prints it (5.6).
- **Every action the app has becomes a command**, and existing buttons call it. That covers:
  - the sidebar and header buttons;
  - quick answers;
  - Mark handled and Show in terminal;
  - New session;
  - remove, restore and undo;
  - mute;
  - updates;
  - sign in to AWS;
  - the hook setup;
  - and settings.
- A command that runs into an error shows it as a notice in the window, or prints it to stderr in the terminal. It never throws past the registry.

### 5.2 The palette and quick open

- **⌘⇧P opens the palette.** It's a fuzzy search over commands whose `when` is true. Each row shows the category, the title and the shortcut. The 5 most recently used commands come first.
  - Enter runs the command. A command that needs arguments (New session needs a folder) opens its own form instead.
- **⌘P opens quick open for agents.** It's a fuzzy search over agent names, folders and machine labels. Enter opens the agent.
  - Typing `>` switches to commands, as in VS Code.
- Both are an overlay in the main window, are keyboard-first, close on Escape, and follow light and dark mode.

### 5.3 Context keys (`when`)

- **A small set of context keys:** `agentOpen`, `agentRemote`, `askSelected`, `textInputFocus`, `paletteOpen`, `dialogOpen`, `trashNotEmpty`, `undoRemoveAvailable`.
- **Expressions:** `&&`, `||`, `!`, and parentheses. There are no comparisons (YAGNI).
- **Plugins can set their own keys**, namespaced `plugin.<id>.*`.

### 5.4 Config files

- **Where:** `~/Library/Application Support/Switchboard/User/settings.json` and `keybindings.json`, the same place VS Code keeps its own. Both are JSONC: comments and trailing commas are allowed.
- **Settings are declared with a schema.** Each setting has an `id` (dotted, e.g. `notify.delivery.blocked`, `notify.quietHours.from`, `classifier.provider`, `cli.shortName`, `cli.aliases`), a `type`, a `default`, a `description` and, optionally, an `enum`.
  - Built-in settings and every plugin's settings use the same mechanism.
  - The file holds **only what the user changed.** Everything else comes from defaults.
- **Read live.** The app watches both files, and a change applies within a second, with no restart.
- **Invalid files:**
  - If a file doesn't parse, the app keeps the last good values and shows a notice: "settings.json has an error on line N: … Your last saved settings are still in use." The notice has an "Open settings.json" button.
  - An unknown key or a wrong type is ignored for that key, with a warning in the same notice. It is never fatal.
- **The app's screens write the file.** The existing screens (notification settings, ask detection, hosts) change only the keys they touch, and keep the user's comments and formatting.
  - **Settings: Open Settings (JSON)** opens the file in the app's built-in JSON editor, which colours, completes and validates against the schema. That editor is shared with the Claude settings editor (its own design). Until that editor exists, the command uses `open -t`, the user's default text editor. It never starts a terminal editor such as vim from the GUI. (The builder's call.)
- **An "All settings" screen** lists every setting from the schema with search, grouped by category, with an editor for each type (toggle, enum, text, number). It shows which settings are changed from their defaults, with a Reset button.
  - **Every setting is listed** (2026-11-24): each leaf of the `Settings` type has a registry entry, except app state. `tests/unit/config/settings-complete.test.ts` reads the type with the TypeScript compiler and fails on a setting with no `spec(...)` line.
  - **Keyboard shortcuts** is its last category: every command with its current key (defaults plus `keybindings.json`), searchable with the rest. Clicking a row records a new key, as on the Keyboard shortcuts screen, and writes `keybindings.json`.
  - **Edit settings.json** (and Settings: Open Settings (JSON), `settings.openJson`) switches the screen to the Monaco JSON editor on the real file, as JSONC, and **Show form** goes back. A second tab, and Open Keybindings (JSON) (`keybindings.openJson`), edits `keybindings.json` the same way.
    - Completions, hovers and inline checks come from JSON Schemas (draft-07) made from the settings registry (`settingsJsonSchema`) and the command registry (`keybindingsJsonSchema`), so they never drift. Main makes them live; copies ship in `resources/schemas/switchboard-settings.json` and `switchboard-keybindings.json`, and a unit test fails when a copy is stale (`UPDATE_SCHEMAS=1` rewrites them).
    - The schemas' ids are their schemastore.org URLs. A file whose `"$schema"` names one gets the bundled copy, offline; the editor never fetches a schema. `"$schema"` is no unknown setting.
    - Save and ⌘S write the whole file through `writeSettingsFile` with kind `switchboard`, the Claude settings editor's one write path. That means a 0600 backup under `<data>/backups/switchboard/` first, then an atomic write. A file changed since it was opened is refused ("changed on disk"), and **Replace it with my text** saves over it. This replaces the Claude settings editor plan's Task 13, by agreement with its lead. Invalid JSON, or the wrong top-level shape, is refused in the window and again in main, and nothing is written. Schema problems are listed under the header; with only those left, Save becomes "Save anyway…", which asks first. Unknown keys aren't schema problems: SettingsStore already warns about them.
    - The form and the JSON stay in sync: the JSON view reloads the file with each change while it has no unsaved edits, and says so when it has. Unsaved text is kept while you switch tabs or go back to the form, unless the file changes meanwhile.
    - A ready-to-submit schemastore.org catalog entry, with test files, is in `docs/schemastore/`. Submitting it is the first user's call.
- **Moving existing settings.**
  - On the first start with this version, the preferences in the database's settings blob are written to `settings.json`. Only values that differ from the defaults are written, and a backup of the blob is kept.
  - From then on, the database keeps only app state (`hooksOffered`, `imported`, the first-run flags), and files are the source of truth for preferences.
  - The move runs once; a flag in the database records that it happened.
- **`keybindings.json`** is a list of `{ "key": "cmd+shift+p", "command": "app.showCommands", "when": "…", "args": … }`.
  - Default bindings come from the registry, and the user's entries are layered on top.
  - `"command": "-agent.remove"` removes a default binding, as in VS Code.
  - Key syntax: `cmd`, `shift`, `alt`, `ctrl`, then the key, with `+` between them. Chords such as `cmd+k cmd+s` are allowed.
- **Keybindings: Open Keyboard Shortcuts** is a searchable list of commands and their keys. Clicking a row records a new key and writes it to `keybindings.json`.
- **Default keybindings** (the builder may add more):
  - ⌘⇧P palette; ⌘P quick open; ⌘N New session; ⌘, settings;
  - ⌘Z undo remove (`!textInputFocus && undoRemoveAvailable`);
  - ⌫ remove the open agent with confirm (`agentOpen && !textInputFocus && !dialogOpen`);
  - ⌘⇧M mute the open agent; ⌘↑ / ⌘↓ previous and next ask (`!textInputFocus`, so they still move the caret while typing).

### 5.5 The terminal command: installing it

- **The script ships inside the app** at `Switchboard.app/Contents/Resources/bin/switchboard`, a small sh script.
  - It runs the app's bundled Node (`ELECTRON_RUN_AS_NODE=1`) on a small CLI file, as VS Code's `code` does.
  - It moves with the app when it updates.
- **Automatic install.** On first launch, and only when the app runs from an `/Applications` path:
  - The app links the script into the first folder on the user's PATH that the user can write to without admin, usually `/opt/homebrew/bin`, then `~/.local/bin`, then `~/bin`. PATH comes from the login shell, which the app already resolves.
  - **It never overwrites or shadows anything.** If any `switchboard` already resolves in the user's login shell (program, alias, function or builtin; see the check below), it leaves things as they are and says so.
  - If no writable folder is on PATH, it says that, with the line to add to `~/.zshrc`.
  - The result shows as a note: "Installed the `switchboard` command. Undo".
- **Repaired on launch.** Each launch checks that the link still points into the running bundle, and fixes it if it's missing or stale. It doesn't do this if the user uninstalled the command.
- **The user's choice is remembered.** Undo or Uninstall records `cli.installed: false` in settings.json, and the app doesn't reinstall until the user clicks Install again.
  - Install and Uninstall are in Settings and in the tray menu, and are also commands: `app.installCommand` and `app.uninstallCommand`.
  - The README gives the manual `ln -s` line.
- **Short name for the command itself** (`cli.shortName`, e.g. `"sb"`):
  - Allowed names are `[a-z0-9_-]+`, which mustn't be `switchboard` and mustn't start with `-`.
  - **Conflict check** in the user's login shell (`zsh -ilc 'whence -w <name>'`, or the user's `$SHELL` equivalent), plus a check of the target folder. A program on PATH, an alias, a function, a builtin, a reserved word, or a file in the target folder counts as a conflict.
  - If there's a conflict, nothing is installed, and the app shows what it is, e.g. "`sb` is a shell function". With no conflict, it installs a second link next to `switchboard`.
  - **It's checked again at every launch.** If something else now takes precedence, the app warns ("`sb` now runs /opt/homebrew/bin/sb, not Switchboard") and changes nothing.
  - Clearing the setting removes the link.

### 5.6 The terminal command: what it does

- **How it reaches the app.** The CLI talks to the running app over a local socket. This is a second socket next to the hook's, at `<data>/cli.sock`, with mode 0600 and owned by the user.
  - If the app isn't running, the CLI starts it (`open -b com.switchboard.app`), waits up to 15 s for the socket, then sends the request.
  - The request is `{ argv, cwd }`. The reply is `{ exit, stdout, stderr }`, or a stream for long output.
- **How argv is read:**
  - no arguments: `app.focus`;
  - a first argument that is an existing path (`.`, `~/x`, `/abs`): `agents.openFolder { folder }`. It matches agents whose folder is that folder or a folder inside it. (The builder's call.)
  - With one match, it opens that agent.
  - With several, it opens quick open with only those agents.
  - With none, it opens New session with the folder filled in.
  - a first argument that is a short name: that command, with the remaining flags mapped to its `args` schema (`--name x` → `{ name: "x" }`; a positional argument → the first positional arg);
  - `--command <id> [--arg value …]` or `--command <id> --json-args '<json>'`: any command;
  - `--help`: built-in and plugin short names and the user's `cli.aliases`, each with its arguments;
  - `--version`: the app version.
- **Built-in short names:**
  - `new [folder] [--name x] [--prompt "…"] [--machine host] [--where tmux|herdr]` → `agent.newSession`. The folder defaults to the current directory. It prints the new agent's name and where it runs.
  - `waiting [--json]` → `asks.listWaiting`. One line per open ask: the clock, the agent, the machine and the question. `--json` prints the asks as JSON.
  - `install-plugin <path|zip|git-url>` → `plugins.install` (5.7). It confirms in the app window, not the terminal.
- **The user's own short names:** `cli.aliases` in settings.json, e.g. `{ "w": "asks.listWaiting" }`. Built-in names are reserved: an alias that clashes is ignored, with a warning.
- **Output and exit codes:**
  - A command's result prints as text through a per-command formatter, or as JSON with `--json`.
  - Exit 0 on success, 1 on a command error (the message on stderr), 2 on bad usage.
  - A command that acts on the window (open, new) brings the window forward.
- **Security (the builder's call):** the socket is mode 0600, inside the data folder, which is mode 0700. That is the same protection the hook socket has. There's no peer-UID check: Node can't do one without a native module, and that isn't worth a new dependency.
- **Commands that type into agents** are marked with the capability they need: quick answers and answering an ask need `asks.answer`, and free-text send needs `agents.send`. The registry checks the mark for every caller:
  - the app's own UI may always call them;
  - plugins need the matching granted capability (5.7);
  - the terminal may run `asks.answer` commands. It may run `agents.send` commands only when `cli.allowSend` is `true` in settings.json, which is off by default. Otherwise it exits 1 with "Sending text from the terminal is off. Set cli.allowSend to true to allow it."
  - The mark exists from stage 1, so no built-in command has to be revisited when plugins arrive.

### 5.7 Plugins

**Packaging**
- A plugin is a folder with `package.json`, holding standard `name`, `version` and `main`, plus a `switchboard` block:
  - `engine`: the API range, e.g. `"^1.0.0"`;
  - `displayName` and `description`;
  - `contributes`: `commands` (id, title, category, cli, when), `settings` (the schema of 5.4), `keybindings`, and, in stage 2, `views`;
  - `requires`: external tools it needs, each with a check and an install hint, e.g. `{ "id": "workiq", "check": { "claudePlugin": "work-iq/workiq" }, "installHint": "…" }`;
  - `capabilities`: what it asks for (below).
- Command IDs are namespaced by the plugin's ID: `teams.postAsk`.

**Install and trust**
- **Plugins ship with their dependencies already bundled** (e.g. with esbuild into `main`). Install never runs `npm install` or any install script. The docs and the sample show how to bundle. (The builder's call.)
- Plugins live in `~/.switchboard/plugins/<id>/`. They install from a folder (copied), a `.zip`, or a git URL (cloned with the user's git).
- **Installing always asks first in the app window**, showing:
  - the plugin's name, publisher (from package.json `author`) and source;
  - "This plugin can run code on your Mac";
  - its capabilities, in plain words.
  Nothing runs until the user confirms.
- Plugins can be turned off and on and uninstalled from a Plugins screen and from commands. Turning one off stops its code and hides its contributions.
- **Capabilities**, granted at install and shown on the Plugins screen:
  - `asks.read`: see asks and agents' messages;
  - `asks.answer`: answer asks through the app's safe sender;
  - `agents.send`: type free text into agents. Asked for separately, with a stronger warning;
  - `network`: reach the internet. The default is allowed, but it's listed;
  - `notify`: show panels.
  - A plugin calling an API it wasn't granted gets an error, and the Plugins screen shows it.
  - This is a guard against mistakes, not a sandbox: plugin code is Node and can do what Node does. The install prompt says so plainly.

**Runtime**
- All enabled plugins run in **one plugin host process**: an Electron `utilityProcess`, started after the window is up.
  - The app talks to it over a MessagePort with a small RPC.
  - A plugin is activated when it's first needed (one of its commands runs, or an event it listens to fires), or at startup if it says `"activation": "startup"`.
- **The app never waits on plugins.**
  - Events are sent to the plugin host and not awaited.
  - A plugin command that takes over 30 s is cancelled.
  - If the host crashes, the app restarts it up to 3 times in 5 minutes, then turns the plugins off with a notice naming the plugin that was active. Asks, detection and sending don't depend on the plugin host.
- **Requirements:** before activating, the host runs each `requires` check. If one fails, the plugin stays inactive, and its card in the Plugins screen shows the install hint and a "Check again" button, the same pattern as the Ollama setup card.

**The API** (package `@switchboard/plugin-api`, TypeScript types and docs in `packages/plugin-api/`)
- **Stage 1:**
  - `commands.register(id, handler)` and `commands.execute(id, args)`;
  - `events.on(name, handler)`. Events: `ask.raised`, `ask.closed`, `agent.added`, `agent.removed`, `agent.turnFinished`, `agent.message`, `machine.stateChanged`, `settings.changed`. Each carries the same shapes as the app's Snapshot types;
  - `asks.list()`, `asks.answer(askId, text)` (with `asks.answer`), `asks.markHandled(askId)`;
  - `agents.list()`, `agents.thread(id)` (with `asks.read`);
  - `settings.get(key)` and `settings.onChange(key, cb)`, for its own settings and read-only built-ins;
  - `ui.notify(text, level)`, `ui.showPanel(...)` (with `notify`) and `ui.openExternal(url)`;
  - `context.set(key, value)` for `plugin.<id>.*` when-keys;
  - `log(...)`, which goes to a per-plugin log file and to the Plugins screen.
- **Stage 2 (views):**
  - `contributes.views` is either a sidebar section or a tab in the agent view.
  - A view is an HTML page from the plugin folder, shown in a sandboxed `WebContentsView`, like Lavish reviews, with no Node.
  - It talks to its plugin through `postMessage`. Plugin pages show as they are, plus a CSS variable set for light and dark mode, so they can match the app.
- **Stage 3 (agent sources):**
  - `sources.register({ id, label, discover(), follow(session), send(session, text), screen?(session) })`.
  - Inside the app, the Claude Code support moves behind the same interface first, without changing behaviour; this is the test. Other sources (OpenCode, Codex) are later projects.

**For plugin authors**
- `packages/plugin-api/` holds the types, the README and the docs for every API.
- `examples/hello-plugin/` is a sample with:
  - one command with a short name;
  - one setting;
  - an `ask.raised` listener that posts a panel;
  - a stage-2 view.
- `switchboard --command plugins.new <folder>` scaffolds a new plugin from the sample.

### 5.8 Stages and order

1. **Commands, palette, keybindings, config files, settings move, and the terminal command.** No plugins yet.
2. **Plugins, stage 1:** host process, install and trust, capabilities, the stage-1 API, requirements checks, the Plugins screen, the API package and the sample.
3. **Plugins, stage 2:** views.
4. **Plugins, stage 3:** agent sources, with Claude Code moved behind the interface.

Each stage is planned and reviewed on its own. The Teams plugin gets its own design after stage 2.

## 6. Testing

- **Unit tests:**
  - the registry and `when` evaluation;
  - the JSONC parser and comment-preserving writes;
  - schema validation and invalid-file handling;
  - the settings move;
  - keybinding resolution (chords, removals, `when`);
  - CLI argv parsing;
  - the short-name conflict check, against a fake shell;
  - plugin manifest validation and capability checks.
- **Integration tests:**
  - the real CLI script against a running app on a temp data folder;
  - install, repair and uninstall of links into a temp PATH folder;
  - the conflict check in a real `zsh` with a temp `ZDOTDIR` defining an alias and a function;
  - the plugin host: starts, activates on a command, crash and restart, timeout;
  - the sample plugin end to end.
- **End-to-end tests:**
  - palette and quick open;
  - Open Keyboard Shortcuts recording a key;
  - the All settings screen;
  - the invalid-settings notice;
  - the plugin install confirm;
  - the Plugins screen;
  - a stage-2 view.
- **Acceptance tests:** keep the existing 24 green at every stage. Add one per stage:
  - stage 1: `switchboard waiting --json` lists an ask raised from a fixture transcript, and `switchboard new . --name x` starts a session in the test tmux;
  - stage 2: installing the sample plugin and running its command from the palette.

## 7. Decided by the first user

- Command palette, and config files like VS Code's.
- Short names for commands, plus `switchboard .`, `switchboard <folder>`, `switchboard new <folder> --name --prompt`, and `switchboard waiting`.
- The terminal command installs itself, and can be installed or removed later from Settings and the menu bar. A user-chosen short name for the command itself (e.g. `sb`), checked for conflicts.
- Plugins: approach A. The examples are agent sources, destinations, and commands and views. Claude Code first; OpenCode and Codex maybe later; Teams needs WorkIQ.

## 8. The builder's calls (for the first user to review)

Most consequential first.

1. **Settings move to files.** settings.json becomes the source of truth for preferences; the database keeps only app state. The move runs once, with a backup (5.4).
2. **Typing into agents is gated.** Commands that type carry a capability mark. Plugins need the capability granted, and the terminal's free-text send is off unless `cli.allowSend` is set (5.6).
3. **One shared plugin host,** not one process per plugin. It's simpler, and a crash takes all plugins down but never the app. It restarts 3 times in 5 minutes, then plugins turn off. A plugin command is cancelled after 30 s (5.7).
4. **Plugins ship bundled.** Install never runs `npm install` (5.7).
5. **Capabilities** are `asks.read`, `asks.answer`, `agents.send` (a stronger warning), `network` (allowed by default, but listed) and `notify`. They guard against mistakes; they are not a sandbox, and the install prompt says so (5.7).
6. **The terminal command installs itself** only when the app runs from Applications. It goes into `/opt/homebrew/bin`, then `~/.local/bin`, then `~/bin`; it's never overwritten and is repaired on launch (5.5).
7. **`switchboard .` matches subfolders too.** One match opens the agent, several open a filtered quick open, and none opens New session (5.6).
8. **The socket** is 0600 inside the 0700 data folder, with no peer-UID check (no native module) (5.6).
9. **"Open Settings (JSON)"** opens the built-in JSON editor (shared with the Claude settings editor), or `open -t` until that exists. It never starts a terminal editor (5.4).
10. **Locations:** `~/Library/Application Support/Switchboard/User/` for settings and keybindings, and `~/.switchboard/plugins/` for plugins (5.4, 5.7).
11. **Keyboard:** ⌘P quick open, with `>` switching to commands; the 5 most recently used commands first; the default keybindings list; and the context keys, with no comparisons in `when` (5.2–5.4).
12. **An "All settings" screen** generated from the schema, with Reset per setting (5.4).
13. **Scope:** no marketplace, no `send` short name, the Teams plugin in its own design after views, and OpenCode and Codex sources deferred. Stage 3 moves Claude Code behind the source interface as its test (2, 5.8).
14. **Order:** this starts after wave G and G5 are in `main` (3).

## 9. Left to the builder

- RPC details, the fuzzy-match algorithm, the palette's look (follow the prototype's style), and the per-command text formatters.
- How the CLI file is built and bundled.
- Exact error and notice wording, beyond what's quoted here.
