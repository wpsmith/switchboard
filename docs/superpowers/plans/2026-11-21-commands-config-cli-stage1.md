# Commands, Config Files and Terminal Command (Stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every action becomes a command reachable from a palette, keyboard shortcuts and a `switchboard` terminal command, with preferences in live, validated `settings.json` and `keybindings.json` files.

**Architecture:**
- A command registry in main holds every command (id, title, category, `when`, short name, capability mark, and where it runs). The renderer evaluates `when` against its context and resolves keys.
- Settings move from the SQLite blob into a flat, dotted-key JSONC `settings.json`. A `SettingsStore` merges it with defaults into the existing `Settings` tree, so existing code keeps reading `Settings` unchanged.
- The terminal command is an sh script in the bundle. It runs a bundled Node CLI that talks to the app over `<data>/cli.sock`.

**Tech Stack:** Electron 45, TypeScript, Vitest, Playwright, `node:sqlite`. No new dependencies; JSONC and the fuzzy match are hand-written.

**Spec:** `docs/superpowers/specs/2026-11-21-commands-config-cli-plugins-design.md`, sections 5.1–5.6 and 6. The main spec is `docs/superpowers/specs/2026-11-19-agent-inbox-design.md`.

**Precondition:** wave G (G1–G4) and G5 are merged into `main`, and the branch `collapse-count` is merged. Branch from `main` after that. Names from G1 (ask detection), G2 (`installUpdate`, `checkForUpdates`) and G5 (`trashSession`, `restoreSession`, undo) are wrapped as commands here. Read their merged code for the exact handler names.

## Global Constraints

- No new runtime or dev dependencies.
- No personal names, hosts, AWS profiles or paths in code or fixtures (decision 11).
- Test-only env overrides use the `SWITCHBOARD_*` pattern (app-paths.ts). Add these:
  - `SWITCHBOARD_USER_DIR`: the folder holding settings.json and keybindings.json. Default `<dataDir>/User`.
  - `SWITCHBOARD_CLI_BIN_DIRS`: a colon-separated list of candidate install folders. Default `/opt/homebrew/bin:~/.local/bin:~/bin`.
  - `SWITCHBOARD_SHELL`: the shell used for PATH and conflict checks. Default `$SHELL`, else `/bin/zsh`.
- Config files are JSONC: comments and trailing commas are allowed. Writes keep the user's comments, key order and unknown keys.
- A broken file never stops the app. The last good values stay in use, and a notice names the file and line.
- **Exact copy:**
  - "settings.json has an error on line N: <message>. Your last saved settings are still in use."
  - "Installed the `switchboard` command. Undo"
  - "Sending text from the terminal is off. Set cli.allowSend to true to allow it."
  - "`<name>` is already <what>", where `<what>` comes from `whence -w`: "a shell function", "an alias", "a builtin", "a reserved word", or the path of a program.
  - "`<name>` now runs <path>, not Switchboard".
- Capability marks: `asks.answer` and `agents.send`. The CLI may run `agents.send` commands only when `cli.allowSend` is `true` (default `false`).
- CLI exit codes: 0 for success, 1 for a command error (message on stderr), 2 for bad usage.
- The CLI socket is mode 0600 inside the 0700 data folder.
- The CLI waits up to 15 s for the socket after starting the app.
- Install folders are tried in this order: `/opt/homebrew/bin`, `~/.local/bin`, `~/bin`. The command is installed automatically only when the bundle runs from a path starting with `/Applications/`.
- Default keybindings (spec 5.4):

  | Key | Command | When |
  |---|---|---|
  | cmd+shift+p | `app.showCommands` | |
  | cmd+p | `app.quickOpen` | |
  | cmd+n | `agent.newSession` | |
  | cmd+, | `settings.open` | |
  | cmd+z | `agent.undoRemove` | `!textInputFocus && undoRemoveAvailable` |
  | backspace | `agent.remove` | `agentOpen && !textInputFocus && !dialogOpen` |
  | cmd+shift+m | `agent.toggleMute` | `agentOpen` |
  | cmd+up / cmd+down | `asks.previous` / `asks.next` | |

- Context keys:
  - renderer: `agentOpen`, `agentRemote`, `askSelected`, `textInputFocus`, `paletteOpen`, `dialogOpen`, `undoRemoveAvailable`;
  - from the snapshot: `trashNotEmpty`.
- Gates for every task: `npm run typecheck`, `npm test`, `npm run test:int`, `npm run build`, `npm run test:e2e`, `npm run test:accept` (24 existing plus this plan's).

## Review Focus

1. **settings.json edited by hand while the app also writes it.** The app re-reads the file just before every write and applies its change to the fresh text, so the user's edit is never lost (test in Task 2).
2. **settings.json deleted, or the User folder missing.** Defaults apply with no notice and no crash. The file is created again only on the app's next write (Task 2).
3. **⌫ or ⌘Z while typing in the composer or any field.** It must never remove or restore an agent (Task 5).
4. **Keys the app doesn't know**, such as from a newer version or a removed plugin. They survive every app write untouched and produce one warning, not an error (Task 1 and Task 2).
5. **`switchboard` run during first launch or while the app is quitting** (no socket yet, or a stale socket file). The CLI starts the app or waits up to 15 s, then exits 1 with "Switchboard didn't start", never hanging (Task 7).

---

### Task A5: Acceptance test for stage 1 (written first, red until Task 7)

**Files:**
- Create: `tests/acceptance/stage5-cli.accept.spec.ts`
- Modify: `tests/acceptance/harness.ts` (export the bundled CLI path `out/cli/switchboard.js`, plus a `runCli(argv: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }>` that runs it with the harness's env)

- [ ] **Step 1: Write the tests**
  - `switchboard waiting --json lists an ask raised from a transcript`: write the existing stage-1 fixture transcript with an ask into the harness projects dir, poll until the ask is in the snapshot, then `runCli(['waiting','--json'])` → exit 0, `JSON.parse(stdout)` has one entry whose `question` equals the fixture question.
  - `switchboard new . --name x starts a session in the test tmux`: `runCli(['new','.','--name','cli-x'], tmpDir)` → exit 0, and stdout contains `cli-x`. Then the harness's private tmux (`tmux -L <harness socket> list-sessions`) lists a session whose name contains `cli-x`.
  - `switchboard with a bad subcommand exits 2`: `runCli(['nosuch'])` → code 2, and stderr contains `switchboard --help`.
- [ ] **Step 2: Run them.** Run `npx playwright test --project=accept tests/acceptance/stage5-cli.accept.spec.ts`. Expected: FAIL, because `out/cli/switchboard.js` doesn't exist.
- [ ] **Step 3: Commit** with `test: stage-1 CLI acceptance tests (red)`.

### Task 1: JSONC parse and comment-preserving edits

**Files:**
- Create: `src/main/config/jsonc.ts`
- Test: `tests/unit/config/jsonc.test.ts`

**Interfaces:**
- Produces:
  - `parseJsonc(text: string): { value: unknown; errors: { line: number; column: number; message: string }[] }`
  - `setTopLevelKey(text: string, key: string, value: unknown | undefined): string`. `undefined` removes the key. Indentation is two spaces for new keys, or whatever the file already uses.
  - `appendToArray(text: string, value: unknown): string`. Only for a top-level array.

- [ ] **Step 1: Write the failing tests.**
  - Parsing `// c\n{ "a": 1, /* b */ "b": [1,2,], }` gives value `{a:1,b:[1,2]}` with no errors.
  - Parsing `{ "a": 1,, }` gives one error at line 1.
  - `setTopLevelKey('{\n  // keep\n  "a": 1\n}\n', 'b', true)` gives text that parses to `{a:1,b:true}` and still contains `// keep`.
  - Replacing `a` keeps its position. Removing `a` keeps the comment.
  - Setting a key on an empty file or `''` gives `{\n  "b": true\n}\n`.
  - An unknown key `"zzz": {"x":1}` survives `setTopLevelKey` on another key, byte for byte.
  - `appendToArray('[\n  // first\n]\n', {key:'cmd+k'})` parses to one element and keeps `// first`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/config/jsonc.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Write a scanner that tokenizes strings, comments and punctuation. Edits splice the text at token offsets, never re-serializing the whole file.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(config): JSONC parser with comment-preserving edits`.

### Task 2: Settings schema, SettingsStore, and the one-time move from the database

**Files:**
- Create: `src/main/config/schema.ts`, `src/main/config/settings-store.ts`
- Modify:
  - `src/shared/types.ts`: add `Settings.cli: { installed?: boolean; shortName?: string; aliases: Record<string, string>; allowSend: boolean }`, and `Snapshot.configProblems: { file: string; line?: number; message: string }[]`;
  - `src/shared/defaults.ts`: `cli: { aliases: {}, allowSend: false }`;
  - `src/main/app-paths.ts`: `userDir`, `settingsFile`, `keybindingsFile`, and `SWITCHBOARD_USER_DIR`;
  - `src/main/store/repo.ts`: `settings()` and `updateSettings()` keep only app state (`hooksOffered`, `imported`, the G-wave first-run flags), plus `preferencesMoved?: true`;
  - `src/main/core.ts`: Settings come from the store, `updateSettings` routes preference keys to the store and state keys to repo, and the snapshot carries `configProblems`;
  - `src/main/fake-core.ts`.
- Test: `tests/unit/config/settings-store.test.ts`, `tests/unit/config/schema.test.ts`

**Interfaces:**
- Produces:
  - `interface SettingSpec { id: string; type: 'boolean' | 'string' | 'number' | 'enum' | 'map'; default: unknown; description: string; category: string; enum?: readonly string[] }`
  - `BUILTIN_SETTINGS: SettingSpec[]`. There is one per leaf of `Settings` except app state, with ids that mirror the tree: `notify.delivery.blocked`, `notify.quiet.from`, `classifier.provider`, `hosts` (a map), `cli.aliases` (a map), `cli.shortName`, `cli.allowSend`, `cli.installed`, `launchAtLogin`, `retentionDays`, and G1's classifier keys.
  - `toFlat(s: DeepPartial<Settings>): Record<string, unknown>` and `fromFlat(flat: Record<string, unknown>, specs: SettingSpec[]): { settings: Settings; warnings: string[] }`. Defaults fill anything missing; a wrong type or unknown key produces a warning and is ignored.
  - `class SettingsStore { constructor(file: string, specs: SettingSpec[], onChange: () => void); load(): void; get(): Settings; problems(): { file: string; line?: number; message: string }[]; update(patch: DeepPartial<Settings>): void; watch(): () => void }`
    - `update` re-reads the file, then calls `setTopLevelKey` for each changed key. It removes the key when the value equals the default.
    - `watch` uses `fs.watch` on the folder with a 200 ms debounce.
  - `movePreferences(repo: Repo, store: SettingsStore): void`. It is one-time, guarded by `preferencesMoved`. It writes only non-default values and keeps a backup: the old blob goes to `<dataDir>/settings-before-files.json`.

- [ ] **Step 1: Write the failing tests.**
  - The defaults round-trip through `toFlat` and `fromFlat` unchanged.
  - Flat `{"notify.quiet.on": true, "nope": 1, "retentionDays": "x"}` gives `quiet.on === true`, `retentionDays === 365`, and 2 warnings.
  - `update({ notify: { soundsOn: false } })` on a file with comments writes `"notify.soundsOn": false` and keeps the comments.
  - `update` with the default value removes the key.
  - **Review Focus 1:** write the file by hand between `load()` and `update()`. Both the hand edit and the update are in the result.
  - **Review Focus 2:** a missing file or folder gives the defaults and no problems. `update` creates the folder and the file.
  - A broken file after a good one: `get()` still returns the last good settings, and `problems()[0].message` starts with "settings.json has an error on line".
  - **Review Focus 4:** an unknown key is kept through `update`.
  - `movePreferences` with a DB blob holding `soundsOn: false` writes only that key, sets `preferencesMoved`, writes the backup file, and is a no-op the second time.
  - The watcher: an external write fires `onChange` once within 1 s.
- [ ] **Step 2: Run** `npx vitest run tests/unit/config`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above, and wire them into core. `movePreferences` runs in `Core.start()` before the first snapshot.
- [ ] **Step 4: Run** `npm test && npm run test:int`. Expected: PASS, with existing settings tests updated to go through the store where they asserted DB storage.
- [ ] **Step 5: Commit** with `feat(config): settings.json with schema, live reload and one-time move`.

### Task 3: Command registry, capability marks, and `when` expressions

**Files:**
- Create:
  - `src/main/commands/registry.ts`
  - `src/shared/when.ts`, shared because the renderer evaluates it
  - `src/shared/commands.ts` (types)
- Modify:
  - `src/shared/ipc.ts`: `listCommands(): Promise<CommandInfo[]>`, `executeCommand(id: string, args?: unknown): Promise<CommandResult>`, and the main → renderer channel `RUN_COMMAND_CHANNEL = 'inbox:runCommand'`;
  - the preload;
  - `src/main/ipc-handlers.ts`.
- Test: `tests/unit/commands/registry.test.ts`, `tests/unit/shared/when.test.ts`

**Interfaces:**
- Produces, in `src/shared/commands.ts`:
  - `type Caller = { kind: 'ui' } | { kind: 'cli' } | { kind: 'plugin'; id: string; granted: string[] }`
  - `interface CommandInfo { id: string; title: string; category: string; when?: string; cli?: string; args?: ArgSpec[]; capability?: 'asks.answer' | 'agents.send'; runsIn: 'main' | 'renderer' }`
  - `interface ArgSpec { name: string; type: 'string' | 'boolean'; positional?: boolean; required?: boolean; description: string }`
  - `type CommandResult = { ok: true; value?: unknown } | { ok: false; error: string }`
- Produces, in `registry.ts`:
  - `class CommandRegistry { register(c: CommandInfo & { run?: (args: Record<string, unknown>) => Promise<unknown> }): void; list(): CommandInfo[]; execute(id: string, args: Record<string, unknown>, caller: Caller, settings: Settings): Promise<CommandResult>; byShortName(name: string): CommandInfo | undefined }`
  - `execute` never throws. It returns `{ ok:false }` for an unknown id, a missing capability, the CLI calling `agents.send` with `cli.allowSend` false (the exact copy), a thrown handler, or a timeout of 30 s.
  - Commands with `runsIn: 'renderer'` are executed by sending `{ id, args }` on `RUN_COMMAND_CHANNEL`. The `ok:true` result needs no value.
- Produces, in `when.ts`: `evalWhen(expr: string | undefined, ctx: Record<string, boolean>): boolean`, supporting `&&`, `||`, `!` and `( )`. An unknown key is false, an empty or undefined expression is true, and a malformed one is false.

- [ ] **Step 1: Write the failing tests.**
  - when: `evalWhen('a && !b', {a:true})` is true; `evalWhen('(a || b) && c', {b:true,c:true})` is true; `evalWhen('a &&', {a:true})` is false; `evalWhen(undefined, {})` is true.
  - The registry:
    - executing a command registered with `capability:'agents.send'` returns the copy "Sending text from the terminal is off. Set cli.allowSend to true to allow it." for the CLI when `allowSend` is false, and runs when it's true;
    - `{kind:'ui'}` always runs it;
    - a plugin caller without `granted:['agents.send']` gets `{ok:false}`;
    - a handler that throws gives `{ok:false,error:<message>}`;
    - the 30 s timeout, using fake timers;
    - registering two commands with the same `cli` makes `byShortName` return the first, with a warning logged.
- [ ] **Step 2: Run** `npx vitest run tests/unit/commands tests/unit/shared/when.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and expose `listCommands` and `executeCommand` (caller `ui`) over IPC.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(commands): registry with capability marks and when-expressions`.

### Task 4: Built-in commands, with the existing buttons going through them

**Files:**
- Create: `src/main/commands/builtins.ts`, `src/renderer/commands.ts` (renderer-side handlers and the context-key computation)
- Modify: the renderer views whose buttons become commands (sidebar.ts, thread.ts, pins.ts, composer.ts, new-session.ts, plus the G-wave views for updates, ask detection and trash), and `src/main/core.ts` (register at start)
- Test: `tests/unit/commands/builtins.test.ts`, `tests/e2e/commands.spec.ts`

**Interfaces:**
- Consumes: `CommandRegistry` (Task 3).
- Produces:
  - `registerBuiltins(reg: CommandRegistry, api: CoreApi, deps: { focusWindow(): void }): void`
  - Renderer: `export function context(): Record<string, boolean>` and `export function runRendererCommand(id: string, args: unknown): void`.
- The commands, with short names, `runsIn` and capability marks:
  - **agent:**
    - `agent.newSession` (cli `new`; args: `folder` positional, `name`, `prompt`, `machine`, `where`; main; returns `{ name, where }`);
    - `agent.open` (args `id`; renderer);
    - `agent.remove` and `agent.restore` (args `id`, default the open agent);
    - `agent.undoRemove` (renderer);
    - `agent.toggleMute`;
    - `agent.showInTerminal`;
    - `agent.send` (args `id`, `text`; capability `agents.send`).
  - **asks:**
    - `asks.listWaiting` (cli `waiting`; main; returns `Ask[]` open, oldest first, each with `sessionName` and `machineLabel`);
    - `asks.answerOption` (args `askId`, `index`; capability `asks.answer`);
    - `asks.markHandled` and `asks.reopen`;
    - `asks.next` and `asks.previous` (renderer).
  - **agents:** `agents.openFolder` (args `folder`; main computes the matches, then the renderer opens, as spec 5.6 describes).
  - **app:**
    - `app.focus`;
    - `app.showCommands` and `app.quickOpen` (renderer);
    - `app.checkForUpdates` and `app.installUpdate` (args `when`);
    - `app.installCommand` and `app.uninstallCommand`;
    - `app.toggleSounds`.
  - **settings:** `settings.open`, `settings.openJson`, `settings.openAll` and `keybindings.open` (renderer).
- Titles follow "Category: Title Case Action", e.g. "Agent: Remove This Agent". Categories are Agent, Asks, Agents, App and Settings.

- [ ] **Step 1: Write the failing tests.**
  - unit: every id above is registered once; ids are unique; every `cli` name is unique; `asks.listWaiting` returns open asks oldest first with `sessionName`; `agents.openFolder` on a parent folder matches agents in subfolders (spec 5.6).
  - e2e: clicking the sidebar's New session, the header mute, and a quick answer each records an `executeCommand` call with the matching id in the FakeCore call log. The existing e2e tests stay green.
- [ ] **Step 2: Run** `npx vitest run tests/unit/commands && npx playwright test --project=e2e tests/e2e/commands.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Each button's handler becomes `window.inbox.executeCommand(id, args)`.
- [ ] **Step 4: Run** all the gates. Expected: PASS, with every existing e2e test green.
- [ ] **Step 5: Commit** with `feat(commands): built-in commands; UI actions go through the registry`.

### Task 5: Palette, quick open and keybindings

**Files:**
- Create:
  - `src/renderer/fuzzy.ts`
  - `src/renderer/views/palette.ts`
  - `src/renderer/keys.ts` (resolution)
  - `src/main/config/keybindings.ts` (loading `keybindings.json` through `parseJsonc`, watching it, and `addBinding`)
  - `src/renderer/views/keybindings.ts` (Open Keyboard Shortcuts)
- Modify:
  - `src/shared/ipc.ts`: `getKeybindings(): Promise<Keybinding[]>` and `addKeybinding(b: Keybinding): Promise<void>`;
  - `src/shared/types.ts`: `interface Keybinding { key: string; command: string; when?: string; args?: unknown }`;
  - styles.css;
  - core and fake-core.
- Test: `tests/unit/renderer/fuzzy.test.ts`, `tests/unit/renderer/keys.test.ts`, `tests/unit/config/keybindings.test.ts`, `tests/e2e/palette.spec.ts`

**Interfaces:**
- `fuzzyScore(query: string, text: string): number | null`. `null` means no match. Matches at the start of a word and consecutive matches rank higher.
- `resolveKey(pressed: string[], bindings: Keybinding[], ctx: Record<string, boolean>): { command: string; args?: unknown } | 'pending' | null`.
  - `pressed` holds the chord so far, e.g. `['cmd+k']`.
  - The last matching binding whose `when` holds wins. A `-id` entry removes the default bindings for that command.
  - `'pending'` means the press is the prefix of a chord, which times out after 1.5 s.
- `loadKeybindings(file: string, defaults: Keybinding[]): { bindings: Keybinding[]; problems: { file: string; line?: number; message: string }[] }` and `addBinding(file: string, b: Keybinding): void`, which uses `appendToArray`.
- Key event normalisation: `cmd+shift+p` order is cmd, ctrl, alt, shift, then the lowercased key. Named keys are `backspace`, `delete`, `up`, `down`, `left`, `right`, `escape`, `enter` and `,`.

- [ ] **Step 1: Write the failing tests.**
  - fuzzy: `fuzzyScore('rta','Agent: Remove This Agent')` is not null; `fuzzyScore('zz','Agent')` is null; 'rem' ranks "Agent: Remove This Agent" above "Agent: Restore From Trash".
  - keys:
    - defaults resolve `cmd+shift+p` to `app.showCommands`;
    - a user entry `{"key":"cmd+shift+p","command":"-app.showCommands"}` removes it;
    - the chord `['cmd+k']` gives 'pending', and then `['cmd+k','cmd+s']` resolves;
    - **Review Focus 3:** `backspace` with `{agentOpen:true,textInputFocus:true}` gives null, and `cmd+z` with `textInputFocus:true` gives null.
  - keybindings: a broken file gives the defaults plus one problem; `addBinding` keeps comments.
  - e2e:
    - ⌘⇧P opens the palette; typing "remove" lists "Agent: Remove This Agent" with its shortcut shown, and Enter runs it;
    - Escape closes the palette;
    - ⌘P lists agents, typing part of a name filters them, and Enter opens the agent;
    - `>` switches to commands;
    - the 5 most recent commands come first;
    - ⌫ in the composer textarea doesn't remove the agent;
    - Open Keyboard Shortcuts: click a row, press ⌘⇧L, and the call log shows `addKeybinding` with `{key:'cmd+shift+l',command:<that id>}`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/renderer tests/unit/config/keybindings.test.ts && npx playwright test --project=e2e tests/e2e/palette.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The palette is an overlay in `#main` with `role="dialog"` and `aria-label="Command palette"`, and its input has `aria-label="Type a command"`.
  - The recent commands are stored in localStorage.
  - The resolver is one `keydown` listener on `document`. `textInputFocus` is true when `document.activeElement` is an input, a textarea or contenteditable.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(commands): palette, quick open and keybindings.json`.

### Task 6: The All settings screen, Open Settings (JSON), and config notices

**Files:**
- Create: `src/renderer/views/all-settings.ts`
- Modify:
  - `src/shared/ipc.ts`: `getSettingSpecs(): Promise<SettingSpec[]>` and `openConfigFile(which: 'settings' | 'keybindings'): Promise<void>`;
  - `src/main/core.ts`: `openConfigFile` runs `open -t <file>`, creating the file as `{}\n` or `[]\n` first if it's missing, through the runner;
  - sidebar.ts: the "All settings" item under Settings, and the config notice;
  - styles.css.
- Test: `tests/e2e/all-settings.spec.ts`, `tests/unit/core.config.test.ts`

**Interfaces:**
- Consumes: `SettingSpec` and `BUILTIN_SETTINGS` (Task 2).
- The notice renders each `Snapshot.configProblems` entry at the top of the sidebar, with an "Open settings.json" button (or "Open keybindings.json") that calls `openConfigFile`.

- [ ] **Step 1: Write the failing tests.**
  - e2e:
    - the All settings screen lists every spec grouped by category;
    - typing "quiet" leaves only the quiet-hours settings;
    - toggling `notify.soundsOn` calls `updateSettings({notify:{soundsOn:false}})`;
    - a changed setting shows "Modified" with a Reset button, and Reset calls `updateSettings` with the default;
    - a snapshot with `configProblems:[{file:'settings.json',line:3,message:'…'}]` shows the exact notice text, and its button calls `openConfigFile('settings')`.
  - unit: `openConfigFile('settings')` on a missing file creates `{}\n`, then runs `open -t <path>`, and never runs `$EDITOR`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(config): All settings screen, Open Settings (JSON), config notices`.

### Task 7: CLI socket, the bundled CLI and the `switchboard` script

**Files:**
- Create:
  - `src/main/cli/server.ts`
  - `src/cli/switchboard.ts`, built to `out/cli/switchboard.js` by a new electron-vite or rollup entry, with no Electron imports
  - `src/cli/argv.ts`
  - `src/cli/format.ts`
  - `resources/bin/switchboard`, an sh script
- Modify:
  - `electron.vite.config.*` for the build entry;
  - `electron-builder.yml`, so the CLI and `bin/` ship in `Contents/Resources`;
  - `src/main/app-paths.ts`: `cliSock: path.join(dataDir, 'cli.sock')`;
  - `src/main/index.ts`: start the server, chmod it 0600, and remove a stale socket file at start.
- Test: `tests/unit/cli/argv.test.ts`, `tests/unit/cli/format.test.ts`, `tests/integration/cli.int.test.ts`

**Interfaces:**
- Consumes: `CommandRegistry.execute`, `byShortName`, and `list` (Task 3); `Settings.cli` (Task 2).
- Produces:
  - `parseArgv(argv: string[], cwd: string, reg: { byShortName(n: string): CommandInfo | undefined; aliases: Record<string, string> }, exists: (p: string) => boolean): { kind: 'run'; id: string; args: Record<string, unknown>; json: boolean } | { kind: 'help' } | { kind: 'version' } | { kind: 'usage'; message: string }`
    - No args → `app.focus`.
    - An existing path → `agents.openFolder {folder: abs}`.
    - Short names and aliases. A built-in name wins over an alias with the same name, with a warning.
    - `--command <id>`, `--json-args '<json>'`, `--<arg> value` and boolean `--flag`.
    - Positionals map to the first `positional` arg spec. A relative folder resolves against `cwd`.
  - `startCliServer(sock: string, handle: (req: { argv: string[]; cwd: string }) => Promise<{ exit: number; stdout: string; stderr: string }>): () => void`. Messages are newline-delimited JSON.
  - `formatResult(id: string, value: unknown, json: boolean): string`.
    - `waiting` prints one line per ask: `<clock>  <agent>  <machine>  <question>`.
    - `new` prints `Started <name> in <where>`.
    - Any other value prints as JSON.
- The script: `resources/bin/switchboard` resolves its own bundle (following symlinks with a `readlink` loop), then `exec`s `ELECTRON_RUN_AS_NODE=1 "<bundle>/Contents/MacOS/Switchboard" "<bundle>/Contents/Resources/cli/switchboard.js" "$@"`.
- The CLI connects to `cli.sock`. If it gets ENOENT or ECONNREFUSED, it runs `open -b com.switchboard.app`, polls the socket every 250 ms for up to 15 s, then exits 1 with "Switchboard didn't start".

- [ ] **Step 1: Write the failing tests.**
  - argv:
    - `[]` gives `app.focus`;
    - `['.']` with the cwd existing gives `agents.openFolder {folder:cwd}`;
    - `['new','./x','--name','a','--prompt','hi there']` gives `agent.newSession {folder:<cwd>/x,name:'a',prompt:'hi there'}`;
    - `['waiting','--json']` sets `json:true`;
    - `['--command','asks.markHandled','--askId','q1']`;
    - `['w']` with `aliases:{w:'asks.listWaiting'}`;
    - an alias named `new` is ignored in favour of the built-in;
    - `['nosuch']` gives usage, and the message includes `switchboard --help`.
  - format: `waiting` text lines for two asks; `--json` round-trips.
  - integration, with a real server in-process on a temp socket and the real built `out/cli/switchboard.js` run with Node:
    - `waiting --json` gives exit 0;
    - an `agent.send` command with `allowSend` false gives exit 1, and stderr holds the exact copy;
    - the socket file is mode 0600;
    - **Review Focus 5:** a stale socket file with no listener, plus a stubbed `open` that does nothing, gives exit 1 "Switchboard didn't start" within 16 s.
- [ ] **Step 2: Run** `npx vitest run tests/unit/cli && npm run build && npx vitest run --config vitest.int.config.ts tests/integration/cli.int.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all the gates, plus `npx playwright test --project=accept tests/acceptance/stage5-cli.accept.spec.ts`. Expected: PASS, so A5 goes green.
- [ ] **Step 5: Commit** with `feat(cli): switchboard command over a local socket`.

### Task 8: Installing, repairing and uninstalling the command, and its short name

**Files:**
- Create: `src/main/cli/install.ts`
- Modify:
  - `src/main/index.ts`: run `ensureInstalled` once the window is up;
  - `src/main/tray.ts`: the Install or Uninstall item;
  - `src/main/core.ts`: wire `app.installCommand`, `app.uninstallCommand` and the result note into the snapshot as `Snapshot.cliNote?: { text: string; undo: boolean }`;
  - the All settings and Settings views: the install row and the short name field;
  - `src/shared/types.ts`;
  - `README.md`: a "Terminal command" section with the manual `ln -s "/Applications/Switchboard.app/Contents/Resources/bin/switchboard" /opt/homebrew/bin/switchboard` line, the short name, and `cli.installed`.
- Test: `tests/unit/cli/install.test.ts`, `tests/integration/cli-install.int.test.ts`, `tests/e2e/cli-install.spec.ts`

**Interfaces:**
- Produces:
  - `whatIs(name: string, shell: string, env: NodeJS.ProcessEnv): Promise<string | null>`. It runs `<shell> -ilc 'whence -w <name>'` for zsh, or `type -t <name>` for bash, with a 5 s timeout, and returns `null` when the name is free. Otherwise it returns "a shell function", "an alias", "a builtin", "a reserved word", or the program's path (from `whence -p`).
  - `ensureInstalled(o: { bundle: string; binDirs: string[]; shell: string; settings: Settings['cli']; firstRun: boolean }): Promise<{ note?: string; installed: boolean }>`
    - It does nothing unless `bundle` starts with `/Applications/` and `settings.installed !== false`.
    - It links `<dir>/switchboard` to `<bundle>/Contents/Resources/bin/switchboard`, using the first dir that is on the login PATH and writable.
    - It repairs a link of ours that is missing or points elsewhere into an old bundle.
    - It never touches a `switchboard` that isn't our link.
    - It handles `settings.shortName` the same way, after `whatIs` passes, and warns with the exact copy when a later `whatIs` shows another program taking precedence.
  - `uninstall(binDirs: string[], bundle: string): void` removes only links that point into a Switchboard bundle.
  - `validShortName(n: string): boolean` checks `/^[a-z0-9_][a-z0-9_-]*$/` and `n !== 'switchboard'`.

- [ ] **Step 1: Write the failing tests.**
  - unit, with a fake fs and shell:
    - not under `/Applications` → nothing;
    - `installed:false` → nothing;
    - the first writable PATH dir is chosen;
    - an existing non-link `switchboard` → not touched, with note "`switchboard` is already /usr/local/bin/switchboard";
    - a link to an old bundle path → repaired;
    - `validShortName('-x')` is false, `validShortName('sb')` is true.
  - integration, with a real zsh and a temp `ZDOTDIR` whose `.zshrc` defines `alias sbx=ls` and `function sbf(){ :; }`:
    - `whatIs('sbx')` is "an alias", `whatIs('sbf')` is "a shell function", `whatIs('cd')` is "a builtin", and `whatIs('sbfree123')` is null;
    - `ensureInstalled` into temp bin dirs creates the link, and `uninstall` removes it only.
  - e2e (FakeCore): the first-run note "Installed the `switchboard` command. Undo", where Undo calls `executeCommand('app.uninstallCommand')`; the short-name field with "sbf" set in the fake's conflict map shows "`sbf` is already a shell function".
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Uninstall sets `cli.installed: false` in settings.json, and Install sets it back to `true`.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(cli): auto-install, repair and short name with conflict checks`.

## Execution waves

- **W1:** A5, Task 1 and Task 3, in parallel (no shared files).
- **W2:** Task 2 (needs 1) and Task 4 (needs 3), in parallel. Both touch core.ts, but in separate functions.
- **W3:** Task 5 (needs 4), Task 6 (needs 2 and 4) and Task 7 (needs 2 and 3), in parallel. 5 and 6 both touch sidebar.ts and styles.css, so the integrator typechecks after each merge.
- **W4:** Task 8 (needs 2, 4 and 7).
