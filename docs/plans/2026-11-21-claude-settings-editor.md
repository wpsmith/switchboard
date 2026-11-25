# Claude Settings Editor (with Permission Insights) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One screen lists every Claude settings file on this Mac. It edits them in Monaco, with schema completion, live errors and a safe save that always makes a 0600 backup in Switchboard's data folder first. For user, project and local files, a panel suggests permission rules from what really ran, and checks every rule before showing it.

**Architecture:**
- Main gains `src/main/claude-settings/`. It holds:
  - the file list (three providers, spec 5.12);
  - one write path, `writeSettingsFile`, with its backups, retention and previous versions. The hook setup moves onto it too;
  - the schema cache with a bundled copy;
  - the rule matcher, a transcript scan in a worker thread, deterministic insights, and the local-model refinement, with its own `insights.db`.
- A `ClaudeSettingsService` serves all of this over its own `claude:*` IPC channels, beside Core rather than inside it. So the real app and the e2e FakeCore both run the real service on real files.
- The renderer gains a `{ kind: 'claude' }` view. It holds the file list, a lazily loaded Monaco editor (JSON language only, workers bundled by Vite), previous versions, the changed-on-disk bar and the insights panel. Insight actions edit the Monaco buffer only. Nothing is written until Save.

**Tech Stack:** Electron 45, TypeScript, Vitest, Playwright, Testcontainers (`ollama/ollama`), `node:sqlite`, `node:worker_threads`. One new dependency, approved: `monaco-editor`.

**Spec:** `docs/specs/2026-11-21-claude-settings-editor-design.md` ("the spec"). The mockup, `docs/designs/claude-settings-editor.html`, gives the layout, classes and copy; where it and the spec differ, the spec wins. Also read the commands spec (`docs/specs/2026-11-21-commands-config-cli-plugins-design.md`, 5.1–5.4) and the local model spike (`docs/spikes/2026-11-21-local-model.md`).

**Precondition:** `main` at or after `64fdd2c` (version 0.5.0). By then these are merged:
- commands stage 1 Tasks 1–3: `jsonc.ts`, `CommandRegistry`, `when.ts`, `SettingsStore` and `BUILTIN_SETTINGS`;
- `npm run ship`;
- `launch.settingsFile`.

Commands stage 1 Tasks 4–8 and the home feed plan may be in flight; see "Where this plan meets the commands plan and the home feed" below. This plan adds no step to `inbox.db`'s migrations. Its tables live in their own `<data>/insights.db`, so it can't collide with the home feed's `user_version` 5.

## Global Constraints

- **Dependencies:** one new runtime dependency, `monaco-editor`, pinned exactly at `0.55.1` (no caret, like every other entry in `package.json`). Task 1 confirms the version with `npm view monaco-editor@0.55.1 version` before installing it. If that version isn't there, it pins the newest `0.55.x` and records it in the commit message. Nothing else is added: no `ajv`, no Monaco Vite plugin, no CodeMirror.
- **Monaco:**
  - It is loaded only on this screen, through `await import('../claude/monaco')`, so it lands in its own chunk.
  - It loads only `monaco-editor/esm/vs/editor/editor.api` and `monaco-editor/esm/vs/language/json/monaco.contribution`. No other language, and no `monaco-editor` root import, which pulls in every language.
  - Its two workers, `editor.worker` and `json.worker`, are bundled by electron-vite with Vite's `?worker` import and served from the app's own files. Nothing comes from a CDN.
  - `enableSchemaRequest: false`. Schemas come only from main.
  - The CSP of `src/renderer/index.html` gains exactly `worker-src 'self'` (and `font-src 'self'` for the codicon font, which `default-src 'self'` already covers). If Task 1's e2e shows that Chromium refuses a `file://` worker, the one allowed alternative is `?worker&inline` with `worker-src 'self' blob:`. Never `'unsafe-eval'`, and `script-src` doesn't change.
- **Backups** (spec 5.5):
  - The path is `<dataDir>/backups/<kind>/<stable-id>/<name>.<timestamp>.bak`.
  - `<kind>` is one of `claude-user`, `claude-project`, `claude-local`, `project-mcp`, `claude-desktop`, `desktop-mcp` or `switchboard`.
  - `<stable-id>` is the first 16 hex characters of the SHA-256 of the file's real path, after symlinks are resolved.
  - `<timestamp>` is `new Date().toISOString().replace(/:/g, '-')`, for example `settings.local.json.2026-11-21T14-03-07.123Z.bak`.
  - Folders are mode **0700** and files **0600**, whatever the original's mode. Each `<stable-id>` folder holds `path.txt` (0600) with the original path.
- **Retention:** after each successful backup, that file's folder keeps its newest **50** `*.bak` files plus every one from the last **30 days** (`KEEP_BACKUPS = 50`, `KEEP_DAYS = 30`).
  - It deletes only names matching `^<name>\.\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.bak$` in that folder.
  - It never deletes the backup just made, and never touches a file outside `<dataDir>/backups/`. Older `<name>.switchboard-backup-*` files next to the original are listed as older backups and never pruned.
- **New-file modes:** 0600, except a project's `.claude/settings.json` and `.mcp.json`, which get 0644. A missing `.claude/` is created on Save with the default mode.
- **The schema:**
  - It is fetched in main from `https://json.schemastore.org/claude-code-settings.json`, following redirects (that URL answers 301 to `https://www.schemastore.org/claude-code-settings.json`).
  - It is cached at `<dataDir>/schemas/claude-code-settings.json`, with `claude-code-settings.meta.json` holding `{ etag, fetchedAt }`. It is refreshed at most once a day (`SCHEMA_REFRESH_MS = 86_400_000`), when the editor opens, with a 10 s timeout.
  - The bundled copy is `resources/schemas/claude-code-settings.json`, plus `resources/schemas/claude-code-settings.meta.json` (`{ fetchedAt }`). It ships as `Contents/Resources/schemas/` through `extraResources`. `scripts/refresh-schema.mjs` refreshes it, and `scripts/release.sh` runs that script before building.
  - The cached copy is used when its `fetchedAt` is newer than the bundled one's.
  - The catalog is `https://www.schemastore.org/api/json/catalog.json`.
- **Strict JSON for Claude files:** comments and trailing commas are errors. Switchboard's own `settings.json` and `keybindings.json` are JSONC. The text is written exactly as typed: nothing reformats it or adds `$schema`.
- **Local only, and secrets never leave:**
  - The insights client is always the Ollama client at `OLLAMA_URL`, even when ask detection uses Bedrock, a gateway or the Anthropic API. There's no setting that points it elsewhere.
  - The one test-only override, `SWITCHBOARD_INSIGHTS_OLLAMA_URL`, is honoured only when its hostname is `127.0.0.1`, `localhost` or `::1`.
  - Nothing from an MCP config, and nothing from a settings file but its `permissions` lists, reaches insights input, the model, the cache or a log. No file's text is ever written to a log.
  - The cache holds rules, risk levels and the model's text, never commands or transcript text.
- **Values:**
  - Promotion needs 3 or more projects.
  - Stale means unused in 90 days (`UNUSED_DAYS = 90`).
  - The model gets at most 300 distinct uses (`INSIGHTS_MAX_USES = 300`), and each call has a 60 s timeout (`INSIGHTS_TIMEOUT_MS = 60_000`).
  - The model's text is cut to 140 characters (`MODEL_TEXT_MAX = 140`).
  - A suggestion shows up to 10 examples (`EXAMPLES_MAX = 10`).
  - The file watcher's debounce is 200 ms. Insights are recomputed 300 ms after the last edit.
- **House rules:**
  - No personal names, hosts, AWS profiles or real paths in code or fixtures. Agents in new fixtures are `api-7a`, `docs-91`, `web-b8`, `infra-5e` and `old-3d`. Paths are temp folders, or `/Users/me/Projects/demo/...` in pure unit tests.
  - Test-only env overrides use the `SWITCHBOARD_*` pattern (Task 2 lists the new ones).
  - **No test ever reads or writes the real `~/.claude`, `~/Library/Application Support/Claude*` or `/Library/Application Support/ClaudeCode`.** When `SWITCHBOARD_DATA_DIR` is set (every test sets it; the real app never does), every Claude path without its own override resolves under `<dataDir>/test-home/`, and the schema URLs are empty, so nothing is fetched (Task 2).
  - No real settings file is copied into fixtures.
  - Commit messages are plain, with no Co-Authored-By or AI attribution.
  - Styles go in `styles.css` and use only palette variables (`tests/unit/renderer/contrast.test.ts`). Monaco's themes read their colours from those variables at runtime.
- **Exact copy** (spec, then the mockup):
  - **The file list:**
    - group headings "Organisation", "User", "Projects", "Claude Desktop", "MCP servers (Claude Desktop)";
    - subtitles "Shared: usually checked in" (`settings.json`), "Only you" (`settings.local.json`), "MCP servers: usually checked in" (`.mcp.json`);
    - a missing file shows "Missing · <subtitle>" and a **Create** button;
    - the applied Desktop configuration has the tag "Applied";
    - a trashed or ended project's agent has the tag "ended";
    - the search placeholder is "Filter by file, project or path";
    - with no match: "No files match “<q>”."
  - **Empty states:**
    - "Pick a file on the left", then "Every Claude settings file Switchboard can find on this Mac is listed there: your organisation's, yours, each project's, Claude Desktop's configurations and its MCP servers.";
    - for a project with no files: "<agent> has no Claude settings files yet", then "Neither .claude/settings.local.json nor .claude/settings.json exists in <path>. Create one; nothing is written until you save.", with "Create settings.local.json" and "Create settings.json".
  - **Banners:**
    - "Set by your organisation — read only." with "Claude Code applies these settings over your own and your projects'. Switchboard never writes this file.";
    - "MCP servers file." with "It holds commands and env blocks that can carry secrets, so its contents are never logged and never sent to any model, local included. It gets JSON checks and backups, and no insights.";
    - "New file." with "Nothing is written until you save" (plus ", which also creates .claude/" for project and local files) and ".";
    - "Restart Claude Desktop for changes to apply.";
    - "Restored from <when>. Save to apply." with "Saving backs up the current file first, then writes this version." and "Undo restore".
  - **The toolbar:** the path, the group line, "Read only", **Previous versions**, **Revert**, **Save** with `⌘S`, or **Save anyway…**, and " · Unsaved changes" or " · New file, not saved".
  - **The problems bar:**
    - "No problems";
    - "1 syntax error. Save is off until it's fixed.";
    - "N schema problems. You can save anyway." (with " · M warnings" when there are warnings);
    - "N warnings. Warnings never block saving.";
    - its right side reads "Schema from <date>" for Claude settings files, or "No schema for this file: JSON syntax checks only";
    - each row is "Line L, col C", then "Syntax: ", "Schema: " or nothing, then the message.
  - **After a save:**
    - "Saved <name> at HH:MM.", plus ", with N schema problems, as you chose" when saved anyway;
    - then "The version that was there was backed up first (mode 0600):" and the backup's path, with a "Previous versions" link;
    - or, for a new file, "Created it with mode 0600." (or 0644), plus ", and the .claude folder" when it made one, then " There was nothing there to back up."
  - **The Save anyway dialog:**
    - the title "Save with schema problems?";
    - "Claude Code's schema reports N problems. Claude Code may ignore or reject these settings.", then one "Line L" row per error;
    - the note "The schema can lag Claude Code: a rule for a tool newer than the schema, or a ")" inside a rule, fails it even though Claude Code accepts it. The backup is made first, as always.";
    - the buttons **Refresh schema** ("Refreshing…" while it works), **Cancel** and **Save anyway**;
    - after a refresh, "Fetched the schema again just now." or "Couldn't fetch the schema just now; this is the copy from <date>.", then "It still reports N problems.", or, when the JSON check didn't answer, "The JSON check didn't answer, so this list is from before the refresh."
  - **The JSON check not answering at Save:** "The JSON check didn't answer, so nothing was saved. Try again."
  - **Unsaved changes:**
    - "Save changes to <name>?", then "Your changes are lost if you don't save them." (or "This new file has not been written yet.");
    - the buttons **Don't save**, **Cancel** and **Save**.
  - **Changed on disk:** "<name> changed on disk", with **Reload**, **Compare** and **Keep mine**.
  - **Previous versions:**
    - the header "Previous versions";
    - each row shows the date and size, with **View**, **Compare with current** and **Restore**;
    - the tag "Older backup, next to the file";
    - with no backups: "No backups yet. Switchboard makes one each time it saves over this file.";
    - when the list can't be read: "Couldn't list the backups.";
    - the footer: "Newest first. Backups are kept in Switchboard's data folder, never next to the file or inside a project:", the folder, then "Folder 0700, files 0600, with path.txt naming the original. Switchboard keeps the last 50, plus everything from the last 30 days.";
    - viewing a backup: "Viewing the backup from <when> · read only";
    - comparing: "Comparing the backup from <when> with the current file", then "N lines only in the backup, M lines only in the current file." ("line" for 1), or "No differences: the backup is the same as the current file." when they match;
    - restoring a backup that's the same as the editor's text: "This backup is the same as the editor's text."
  - **Insights:**
    - the headings "Permission insights" and "Permission insights · user";
    - "These N rules cover X% of what ran here." ("This 1 rule covers X% of what ran here." for one), then "Your current rules cover Y%. Suggestions are ranked by prompts saved.";
    - a suggestion's counts: "<uses> uses in <sessions> sessions · <saved> prompts saved", with "use", "session" and "prompt" in the singular for 1 (the mockup's `plural`);
    - the risk tags `low`, `medium` and `high`;
    - "Also allows commands that never ran here." ("files" for path rules, "domains" for WebFetch, "tools" for mcp__ rules, "uses" otherwise);
    - the actions **Add to allow**, **Add to deny**, **Remove**, "Replace with <a> and <b>", and "Remove from N projects";
    - an applied suggestion: "Added to allow" (or "Added to deny", "Removed", "Replaced"), then the rule, then "Unsaved: in the editor only, until you save.", with **Undo**;
    - "Fix the JSON errors to apply suggestions.";
    - "Grouped without a local model." with the link "Set up a local model for smarter grouping";
    - "Refining with <model>…";
    - "Your organisation's rules are the only ones Claude uses here.";
    - a stale rule with less history: "No use in the last N days (history starts <date>)."; with full history: "No use in the last 90 days.";
    - a deny suggestion: "You rejected it N times in M sessions · would have blocked 0 approved uses", singular for 1;
    - the examples' links "Show uses" and "Show rejected uses" ("Hide …" when open), with the note "Read just now from this folder's transcripts.";
    - the Remove dialog: "Remove <rule> from N projects?", "Your user settings already allow it. These lines would go:" ("deny" for deny rules), and the note "Each file is backed up into Switchboard's data folder first, then written. The file open in the editor isn't touched.", with **Cancel** and "Remove from N files";
    - its results: "Removed <rule> from N files", with one row per file, "<project> · <name>: removed. The version that was there was backed up first:" and the backup's path, or "<project> · <name>: not written. <reason>." (for example "<name> has none of those lines now").
  - **Opening it:**
    - the sidebar item "Claude settings" in the Settings section;
    - the agent header's gear, with `aria-label` and `title` "Claude settings for this project".
  - **Commands:**

    | Id | Title | Category | `when` |
    |---|---|---|---|
    | `claude.editUserSettings` | "Edit User Settings" | "Claude" | |
    | `claude.editProjectSettings` | "Edit Project Settings" | "Claude" | `agentOpen && !agentRemote` |
    | `claude.openSettingsFiles` | "Open Settings Files" | "Claude" | |
    | `jsonEditor.save` | "Save File" | "JSON Editor" | `jsonEditorFocus` |
    | `settings.openJson` | "Open Settings (JSON)" | "Settings" | |
    | `keybindings.openJson` | "Open Keybindings (JSON)" | "Keybindings" | |

    All are `runsIn: 'renderer'`, with no handlers in main. `claude.editProjectSettings` takes `args: [{ name: 'id', type: 'string', description: 'The agent; the open one by default' }]`.
- **Gates for every task:**
  - `npm run typecheck`, `npm test`, `npm run test:int`, `npm run build`, `npm run test:e2e` and `npm run test:accept`;
  - the existing acceptance tests, plus A1's, which may stay red until W5 ends.
- **Merging:** each task ends by merging its branch into `main` from the repo root, then running `npm run ship`. That bumps the minor version, builds, and installs to `/Applications`. A task whose ship fails isn't done.

## Where this plan meets the commands plan (stage 1) and the home feed

- **Commands now.**
  - Task 3's `CommandRegistry` is on `main` (`Core.commands`, `FakeCore.commands`).
  - This plan adds `src/main/commands/claude.ts`. It exports:
    - `CLAUDE_COMMANDS: CommandInfo[]`: the six commands above;
    - `CLAUDE_KEYBINDINGS: { key: string; command: string; when?: string }[]`: `[{ key: 'cmd+s', command: 'jsonEditor.save', when: 'jsonEditorFocus' }]`;
    - `registerClaudeCommands(reg: CommandRegistry): void`.
  - The Core and FakeCore constructors each call `registerClaudeCommands(this.commands)` (T1). `settings.openJson` and `keybindings.openJson` join the list in T13, not T1.
  - The renderer's `views/claude-settings.ts` exports `runClaudeCommand(id: string, args: Record<string, unknown>): boolean`. It handles the six ids and returns false for any other. Until Task 4 exists, it subscribes `window.inbox.onRunCommand` itself.
  - It also exports `jsonEditorFocus(): boolean`.
- **Commands Task 4 (built-ins).**
  - It must not register any of the six ids, because `register` throws on a duplicate.
    - Its list drops `settings.openJson`. This plan owns it, and also `keybindings.openJson` (commands spec 5.1 names it; Task 4's `keybindings.open` is Task 5's "Open Keyboard Shortcuts" list and stays there).
    - If Task 4 merged first with `settings.openJson`, T13 deletes that registration and its renderer handler.
  - It may move the `registerClaudeCommands` call into `registerBuiltins`.
  - Its `runRendererCommand` calls `runClaudeCommand(id, args)` first, and its `context()` adds `jsonEditorFocus: jsonEditorFocus()`. Then it deletes the subscription in `views/claude-settings.ts` marked `// until runRendererCommand (commands plan Task 4)`.
  - If Task 4 lands before T1, T1 makes those two additions instead of subscribing.
- **Commands Task 5 (palette and keybindings).**
  - It adds `...CLAUDE_KEYBINDINGS` to its defaults.
  - It deletes the one Monaco `addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, …)` line in `src/renderer/claude/monaco.ts`, marked `// until keybindings.json (commands plan Task 5)`. Otherwise ⌘S would save twice.
  - The palette evaluates `claude.editProjectSettings`'s `when`. Until then, `runClaudeCommand` ignores that command for a remote agent.
- **Commands Task 6 (All settings and Open Settings (JSON)).**
  - It doesn't build `openConfigFile`'s `open -t`. Its config notice buttons run `executeCommand('settings.openJson')` or `executeCommand('keybindings.openJson')`, which open this editor.
  - If Task 6 merged first with `openConfigFile`, T13 removes `openConfigFile` from `ipc.ts`, Core, FakeCore and `tests/unit/core.config.test.ts`, and repoints the notice buttons.
  - The All settings screen stays Switchboard's own (spec 2: no form-based screen for Claude settings).
- **Settings.** T11 adds `claude.insights.model` to `Settings`, `DEFAULT_SETTINGS` and `BUILTIN_SETTINGS`, as a `string` with no default, in the category "Claude settings". Task 2's `SettingsStore` is merged, so it lives in `settings.json` from the start.
- **SettingsStore's own writes** (`update`) keep their writer: they're changes the app makes key by key, not Saves. Only Saves from this editor go through `writeSettingsFile` with kind `switchboard`. The store's watcher then reloads the file within a second.
- **The home feed plan** (`docs/plans/2026-11-21-home-feed.md`):
  - Its `view.*` and `home.*` commands live in `src/main/commands/home.ts`, and none of their ids clash with these.
  - Both plans add one constructor line to `core.ts` and `fake-core.ts`, and both subscribe `onRunCommand` until Task 4. Each handler ignores ids it doesn't own.
  - Its T5 removes `{ kind: 'empty' }` and adds `{ kind: 'home' }` in `router.ts`. This plan adds `{ kind: 'claude'; path?: string; project?: string }` to the same union, and `guardLeave` (T8). The edits are next to each other, so whoever merges second resolves the union by hand.
  - Its ⌘1 to ⌘3 work while typing, including inside Monaco. They navigate, so they pass through `guardLeave`, and a changed buffer asks "Save changes to <name>?" first.
  - Its `parse.ts` change (`isApiError`) and this plan's T5 (`rejectedIds`, `permissionMode`) add separate fields to `TranscriptEntry`.

## Review Focus

1. **The file changes on disk while it's open.** Claude Code writes `settings.local.json` itself when the user picks "don't ask again".
   - A save whose `baseHash` no longer matches is refused with `conflict`, and nothing is written (test in T3).
   - The watcher reloads an unchanged buffer quietly. A changed buffer shows "<name> changed on disk", and Keep mine backs up the disk version before writing (tests in T7 and T9).
   - The app's own save doesn't trigger the bar (T9).
2. **A write that fails half-way: the disk is full, or the backup fails.**
   - A backup that can't be written, or that reads back different, writes nothing.
   - A temp write that fails with `ENOSPC`, or a rename that throws, leaves the original byte for byte, and removes the temp file (tests in T3).
3. **A symlinked settings file (dotfiles).** The link stays a link and its target is written. The backup's stable id comes from the target's real path, and a new file through a symlinked folder lands in the real folder (tests in T3).
4. **Monaco's workers inside Electron's CSP and sandbox, from `file://`.**
   - The built app shows JSON diagnostics and completions, which come from the worker.
   - There are no `securitypolicyviolation` events and no CSP console errors.
   - Every request the window makes is `file:`, `data:` or `blob:`, never `http(s)` (tests in T1 and T8).
5. **A rule the model suggests that is wider than what was observed.**
   - A rule that matches a rejected use, overlaps a managed deny, is on the never-suggested list, or fails the rule pattern is dropped.
   - A claimed use it doesn't match is dropped, and a rule left with none goes.
   - A risk below the floor is raised (tests in T11).
   - The panel labels every wildcard "Also allows commands that never ran here." (T12).

---

### Task A1: Acceptance test for editing settings.local.json with an insight (written first, red until W5 ends)

**Files:**
- Create: `tests/acceptance/claude-settings.accept.spec.ts`
- Modify: `tests/acceptance/harness.ts`:
  - `StubSession` gains `toolUse(name: string, input: Record<string, unknown>, result: 'ok' | 'rejected', mode?: string): Promise<void>`. It appends an assistant line with one `tool_use` block (a fresh `toolu_` id), then a user line with its `tool_result`. A rejection's text is "The user doesn't want to proceed with this tool use. The tool use was rejected." The user line carries `permissionMode: mode ?? 'default'`.
  - The env gains `SWITCHBOARD_CLAUDE_MANAGED`, `SWITCHBOARD_DESKTOP_CONFIG_LIBRARY` and `SWITCHBOARD_DESKTOP_MCP`, each pointing to a path under the harness root that doesn't exist. It also sets `SWITCHBOARD_SCHEMA_URL=''`, so the bundled schema is used and nothing is fetched, and `SWITCHBOARD_INSIGHTS_OLLAMA_URL=http://127.0.0.1:9`, so no real model answers.

**Interfaces:**
- Consumes the gear (T8), `window.inbox.listBackups` (T7), the insights panel (T12) and `writeSettingsFile` (T3).

- [ ] **Step 1: Write the test.** `from the gear, an insight's Add to allow, then Save, writes the rule and a 0600 backup in the data folder`:
  - `acc.addSession('api-7a')`;
  - write `<cwd>/.claude/settings.local.json` as `{\n  "permissions": {\n    "allow": ["Bash(git status)"]\n  }\n}\n`, mode 0600;
  - then `toolUse('Bash', { command: 'npm test' }, 'ok')` three times and `toolUse('Bash', { command: 'npm publish' }, 'rejected')`;
  - open the agent, and click the header button named "Claude settings for this project";
  - the toolbar path ends with `.claude/settings.local.json`. The insights panel shows a card with `Bash(npm test:*)`, "3 uses in 1 session", and the risk `medium`;
  - click its **Add to allow**. The card reads "Added to allow", and the file on disk is unchanged;
  - press ⌘S;
  - the file parses to `permissions.allow` equal to `["Bash(git status)", "Bash(npm test:*)"]`;
  - `<data>/backups/claude-local/` holds one folder of 16 hex characters, with `path.txt` (the file's real path) and one `settings.local.json.*.bak`. That backup has mode 0600, and its text is the original;
  - `<cwd>/.claude/` holds only `settings.local.json`;
  - the deny section shows `Bash(npm publish:*)` with "would have blocked 0 approved uses".
- [ ] **Step 2: Run it.** Run `npx playwright test --project=accept tests/acceptance/claude-settings.accept.spec.ts`. Expected: FAIL, because there's no button named "Claude settings for this project".
- [ ] **Step 3: Commit** with `test: Claude settings editor acceptance test (red)`, then merge into `main` and run `npm run ship`.

### Task 1: monaco-editor, its workers, the CSP, the commands and the empty screen

**Files:**
- Modify:
  - `package.json` and `package-lock.json`: `"monaco-editor": "0.55.1"` in `dependencies`;
  - `src/renderer/index.html`: the CSP gains `worker-src 'self'`;
  - `src/renderer/router.ts`: `View` gains `{ kind: 'claude'; path?: string; project?: string }`;
  - `src/main/core.ts` and `src/main/fake-core.ts`: one constructor line each, `registerClaudeCommands(this.commands)`.
- Create:
  - `src/main/commands/claude.ts`;
  - `src/renderer/claude/monaco.ts`;
  - `src/renderer/claude/theme.ts`;
  - `src/renderer/views/claude-settings.ts`, the shell. T8 replaces its body;
  - `tests/unit/commands/claude.test.ts`, `tests/unit/renderer/claude-theme.test.ts`, `tests/e2e/claude-monaco.spec.ts`.

**Interfaces:**
- Consumes `CommandRegistry` and `CommandInfo`.
- Produces, in `src/main/commands/claude.ts`: `CLAUDE_COMMANDS` (the first four rows of the table; T13 adds the other two), `CLAUDE_KEYBINDINGS` and `registerClaudeCommands`.
- Produces, in `src/renderer/claude/monaco.ts`:
  ```ts
  export interface Marker { line: number; column: number; message: string; severity: 'error' | 'warning' }
  export interface JsonEditor {
    open(f: { uri: string; text: string; schema: object | null; strict: boolean; readOnly: boolean }): void;
    text(): string;
    /** Replaces the text as one undoable edit spanning only the changed range (common prefix and suffix kept). */
    applyText(text: string): void;
    /** Replaces the text and clears undo history (load, reload, revert). */
    load(text: string): void;
    markers(): Marker[];
    onChange(cb: () => void): void;
    onMarkers(cb: (m: Marker[]) => void): void;
    reveal(line: number, column: number): void;
    showDiff(left: { text: string; label: string }, right: { text: string; label: string }): void;
    closeDiff(): void;
    focused(): boolean;
    dispose(): void;
  }
  export async function createJsonEditor(host: HTMLElement, o: { onSave(): void }): Promise<JsonEditor>;
  ```
  - `open` sets `monaco.languages.json.jsonDefaults.setDiagnosticsOptions({ validate: true, enableSchemaRequest: false, schemaValidation: 'error', comments: strict ? 'error' : 'ignore', trailingCommas: strict ? 'error' : 'ignore', schemas: schema ? [{ uri: uri + '#schema', fileMatch: [uri], schema }] : [] })` before setting the model. Only one editor shows at a time, so global options are switched on each open.
  - `self.MonacoEnvironment.getWorker` returns `new JsonWorker()` for the label `json`, and `new EditorWorker()` for anything else.
- Produces, in `src/renderer/claude/theme.ts`: `export function themeFromCss(get: (name: string) => string, dark: boolean): monaco.editor.IStandaloneThemeData`. It maps `--bg`, `--ink`, `--ink-3`, `--teal`, `--late` and `--line` (the names styles.css already uses) to the editor's background, foreground, line numbers, strings, errors and the selection. `monaco.ts` re-registers `switchboard-light` and `switchboard-dark` on each `matchMedia('(prefers-color-scheme: dark)')` change.
- Produces, in `views/claude-settings.ts`: `registerView('claude', …)`. Until T8, it draws `<div class="cs"><div class="cs-ed"></div></div>` and opens a strict editor on `{\n}\n` with no schema. It also exports `runClaudeCommand` (all four ids navigate to `{ kind: 'claude' }` for now) and `jsonEditorFocus`.

- [ ] **Step 1: Write the failing tests.**
  - unit:
    - `registerClaudeCommands` registers the four ids once, with the exact titles, categories and `when`, all `runsIn: 'renderer'`. Calling it twice throws.
    - `CLAUDE_KEYBINDINGS` equals the one binding.
    - `themeFromCss` with a stub `get` puts `--late`'s value in `editorError.foreground`, and gives `base` `vs-dark` when dark.
  - e2e (`claude-monaco.spec.ts`, on the existing FakeCore fixture, after `npm run build`):
    - `executeCommand('claude.openSettingsFiles')` shows a `.monaco-editor`;
    - **Review Focus 4:**
      - type `{"a": }`. Within 5 s, `.squiggly-error` appears (diagnostics run in `json.worker`);
      - `page.on('request')` records only `file:`, `data:` and `blob:` URLs;
      - a `securitypolicyviolation` listener (added with `addInitScript`) records none, and the console has no message containing "Content Security Policy";
    - `emulateMedia({ colorScheme: 'dark' })` changes `.monaco-editor .monaco-editor-background`'s background colour;
    - ⌘S inside the editor calls the `onSave` stub, which the shell counts on `window.__claudeSaves` (test-only, set only in the shell, and gone in T8).
  - the bundle: after `npm run build`, `out/renderer/assets/` holds a `json.worker-*.js` and an `editor.worker-*.js`. `index-*.js` doesn't contain the string `monaco-editor` (Monaco is a lazy chunk). Check these in a `tests/unit/build-monaco.test.ts` that is skipped when `out/` is missing.
- [ ] **Step 2: Run** `npx vitest run tests/unit/commands/claude.test.ts tests/unit/renderer/claude-theme.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Install and implement.**
  - First run `npm view monaco-editor@0.55.1 version`. Then `npm install --save-exact monaco-editor@0.55.1`, the only package install in this plan.
  - Implement the interfaces above.
  - The `addCommand` for ⌘S carries the comment `// until keybindings.json (commands plan Task 5)`. The `onRunCommand` subscription carries `// until runRendererCommand (commands plan Task 4)`.
- [ ] **Step 4: Run** all the gates. Expected: PASS. If the worker is refused under `file://`, switch to the CSP alternative in Global Constraints and say so in the commit message.
- [ ] **Step 5: Commit** with `feat(claude-settings): monaco-editor with bundled JSON workers, commands and the screen shell`, then merge into `main` and run `npm run ship`.

### Task 2: Paths, file references and the file list

**Files:**
- Create:
  - `src/shared/claude-settings.ts` (types);
  - `src/main/claude-settings/files.ts`;
  - `tests/unit/claude-settings/files.test.ts`.
- Modify: `src/main/app-paths.ts` and `tests/unit/app-paths.test.ts`.

**Interfaces:**
- Produces, in `src/shared/claude-settings.ts`:
  ```ts
  export type SettingsKind = 'managed' | 'claude-user' | 'claude-project' | 'claude-local' | 'project-mcp' | 'claude-desktop' | 'desktop-mcp' | 'switchboard';
  export interface SettingsFileRef {
    provider: 'claude-code' | 'claude-desktop' | 'switchboard';
    machine: MachineId;            // 'local' in this phase
    path: string;                  // as listed, before symlinks are resolved
    kind: SettingsKind;
    scope: 'managed' | 'user' | 'project' | 'desktop' | 'desktop-mcp' | 'switchboard';
    label: string;                 // the file name, or the Desktop configuration's name
    subtitle: string;
    readOnly: boolean;
    format: 'json' | 'jsonc';
    exists: boolean;
    project?: { cwd: string; name: string; ended: boolean };
    applied?: boolean;
  }
  export interface SettingsProvider {
    id: SettingsFileRef['provider'];
    label: string;
    list(machine: MachineId): Promise<SettingsFileRef[]>;
    schemaFor(ref: SettingsFileRef): Promise<object | null>;
  }
  ```
- Produces, in `app-paths.ts`, new `AppPaths` fields, each with its test-only override:
  - `claudeManaged`: `SWITCHBOARD_CLAUDE_MANAGED`, default `/Library/Application Support/ClaudeCode/managed-settings.json`;
  - `desktopConfigLibrary`: `SWITCHBOARD_DESKTOP_CONFIG_LIBRARY`, default `~/Library/Application Support/Claude-3p/configLibrary`;
  - `desktopMcp`: `SWITCHBOARD_DESKTOP_MCP`, default `~/Library/Application Support/Claude/claude_desktop_config.json`;
  - `backupsDir`: `<dataDir>/backups`; `schemasDir`: `<dataDir>/schemas`; `insightsDb`: `<dataDir>/insights.db`;
  - `schemaUrl`: `SWITCHBOARD_SCHEMA_URL`, default `https://json.schemastore.org/claude-code-settings.json`;
  - `schemaCatalogUrl`: `SWITCHBOARD_SCHEMA_CATALOG_URL`, default `https://www.schemastore.org/api/json/catalog.json`;
  - **the test guard:** when `SWITCHBOARD_DATA_DIR` is set, the defaults of `claudeSettings`, `claudeManaged`, `desktopConfigLibrary`, `desktopMcp` and `projectsDir` move under `<dataDir>/test-home/` (the same relative paths), and the two URLs default to `''`. An explicit override always wins. `''` means "don't fetch".
- Produces, in `files.ts`:
  - `export function claudeCodeProvider(o: { paths: AppPaths; sessions: () => Promise<Session[]>; exists?: (p: string) => boolean }): SettingsProvider`
  - `export function claudeDesktopProvider(o: { paths: AppPaths; exists?; readJson?: (p: string) => unknown }): SettingsProvider`
  - `export async function listSettingsFiles(providers: SettingsProvider[]): Promise<SettingsFileRef[]>`, in the order managed, user, projects (by name), Desktop configurations (in `_meta.json` order), then Desktop MCP.
  - `export function projectsOf(sessions: Session[]): { cwd: string; name: string; ended: boolean }[]`. It takes the distinct `cwd` of sessions with `machine === 'local'`, including ended and trashed ones. The name is the most recently active one's `name`. `ended` is true when every session there is trashed or ended.
  - `schemaFor` returns `null` here. T7 wires in the schema cache.
- **The rules** (spec 5.1):
  - The managed file is listed only when it exists, with `readOnly: true`.
  - The user file is always listed: `exists: false` shows Create.
  - Each project lists `.claude/settings.json` (kind `claude-project`), `.claude/settings.local.json` (`claude-local`) and `.mcp.json` (`project-mcp`), whether or not they exist.
  - The Desktop group is listed only when `_meta.json` reads. Each entry `{ id, name }` gives `<dir>/<id>.json` (kind `claude-desktop`, label `name`, `applied: id === appliedId`). GUID files not in `_meta.json` aren't listed. `_meta.json` itself is never a ref.
  - `claude_desktop_config.json` (kind `desktop-mcp`) is listed only when it exists.
  - Every Claude file has `format: 'json'`.
  - Listing never reads a file's contents, except `_meta.json`.

- [ ] **Step 1: Write the failing tests.**
  - app-paths:
    - **house rule:** with only `SWITCHBOARD_DATA_DIR=/tmp/x` set, `claudeSettings`, `claudeManaged`, `desktopConfigLibrary`, `desktopMcp` and `projectsDir` all start with `/tmp/x/test-home/`, and `schemaUrl === ''`;
    - with no env at all, `schemaUrl` is the schemastore URL and `claudeManaged` is the `/Library/...` path;
    - an explicit override wins over the guard.
  - files, on a temp tree:
    - **project grouping:** three sessions in two folders, one trashed, give two projects, each named after its most recent session, and a folder whose sessions are all trashed has `ended: true`. A remote session's folder isn't listed.
    - **missing files:** a project with only `settings.json` lists three refs, with `settings.local.json` and `.mcp.json` at `exists: false`, and the subtitles as given.
    - **Desktop:** with `_meta.json` `{ appliedId: 'A', entries: [{ id: 'A', name: 'Default' }, { id: 'B', name: 'Work' }] }`, plus `A.json`, a stray `C.json` and a `.DS_Store`:
      - you get two refs, "Default" with `applied: true` and `exists: true`, and "Work" with `exists: false`;
      - no ref for `C.json` or `_meta.json`;
      - with no folder, the group is empty.
    - **managed:** present gives a read-only ref first; absent gives none.
    - **MCP:** `claude_desktop_config.json` is listed only when present.
    - Listing never opens any file but `_meta.json`, checked with a `readJson` spy.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/files.test.ts tests/unit/app-paths.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `npm run typecheck && npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): settings file references, the file list, and test-safe paths`, then merge into `main` and run `npm run ship`.

### Task 3: writeSettingsFile, the main-side check, backups, retention and the hook setup

**Files:**
- Create:
  - `src/main/claude-settings/write.ts` and `src/main/claude-settings/check.ts`;
  - `tests/unit/claude-settings/write.test.ts` and `tests/unit/claude-settings/check.test.ts`.
- Modify:
  - `src/main/hooks/settings-edit.ts`: `applyHookEdit` moves onto `writeSettingsFile`, which fixes its 0644 backup;
  - `src/main/hooks/install-flow.ts`: `hookSetup(settingsPath, hookCmd, backupsDir, now?)`;
  - `src/main/index.ts`: passes `paths.backupsDir`;
  - `tests/unit/hooks/settings-edit.test.ts` and `tests/unit/hooks/install-flow.test.ts`: the new backup path and mode.

**Interfaces:**
- Consumes `SettingsFileRef` and `SettingsKind` (T2), and `parseJsonc`.
- Produces, in `src/shared/claude-settings.ts`:
  ```ts
  export type WriteRefusal = 'not-listed' | 'read-only' | 'syntax' | 'shape' | 'rule' | 'conflict' | 'backup' | 'write';
  export type WriteResult =
    | { ok: true; hash: string; backup: string | null; created: boolean; createdDir: boolean; mode: number; at: number }
    | { ok: false; reason: WriteRefusal; message: string; rules?: string[]; line?: number };
  export interface BackupInfo { file: string; at: number; size: number; older: boolean }
  ```
- Produces, in `check.ts`:
  - `export function checkText(text: string, t: { format: 'json' | 'jsonc'; kind: SettingsKind; path: string }, rulePattern: RegExp | null): { syntax?: { line: number; column: number; message: string }; shape?: string; badRules: string[] }`
    - `json` uses `JSON.parse`. The line comes from `parseJsonc`'s first error when it reports one, else line 1.
    - `jsonc` uses `parseJsonc`.
    - The top level must be an object, or an array for `keybindings.json`.
    - `badRules` holds every string in `permissions.allow`, `deny` and `ask` that fails `rulePattern`, for kinds `managed`, `claude-user`, `claude-project` and `claude-local` only. With `rulePattern === null`, it's `[]`.
- Produces, in `write.ts`:
  - `export const KEEP_BACKUPS = 50; export const KEEP_DAYS = 30;`
  - `export function hashText(text: string): string`, the SHA-256 hex of the UTF-8 bytes;
  - `export function stableId(realPath: string): string`;
  - `export function backupName(name: string, at: Date): string`;
  - `export type WriteIo`: the subset of `node:fs/promises` it uses (`readFile`, `writeFile`, `open`, `rename`, `rm`, `mkdir`, `chmod`, `stat`, `lstat`, `realpath`, `readdir`, `copyFile`), defaulting to the real one. Tests replace single functions;
  - `export async function writeSettingsFile(ref: Pick<SettingsFileRef, 'path' | 'kind' | 'readOnly' | 'format'>, text: string, baseHash: string | null, o: { saveAnyway: boolean; backupsDir: string; rulePattern: RegExp | null; now?: () => Date; io?: Partial<WriteIo> }): Promise<WriteResult>`
  - `export async function listBackups(ref: Pick<SettingsFileRef, 'path' | 'kind'>, backupsDir: string): Promise<BackupInfo[]>`, newest first. It lists the data-folder backups plus, for `claude-user`, `<name>.switchboard-backup-*` next to the real file (`older: true`; their time is the file's `mtime`);
  - `export async function readBackup(ref, backupsDir, file: string): Promise<string>`. It refuses any `file` that `listBackups` doesn't return;
  - `export async function pruneBackups(folder: string, name: string, keep: string, now: Date): Promise<string[]>`, which returns the deleted names.
- **The algorithm**, in order (spec 5.5). Any refusal returns before anything is written:
  1. `readOnly` → `read-only`.
  2. `checkText`: syntax → `syntax` (even with `saveAnyway`); shape → `shape`; `badRules.length && !saveAnyway` → `rule`, with `rules`.
  3. The real path: `realpath(path)`, or, when the file is missing, `realpath(dirname)` + `basename`. When the folder is missing too, the target is the path as given, and step 6 creates `.claude/`.
  4. The current hash is `hashText(readFile(real))`, or `null` when missing. If it differs from `baseHash`, return `conflict`, "<name> changed on disk".
  5. Backup, when the file exists:
     - `mkdir` the folder `recursive` with mode 0700, then `chmod` it 0700;
     - write `path.txt` if missing (0600, flag `wx`);
     - write the bytes to `backupName(...)` with flag `wx` and mode 0600, then `chmod` 0600;
     - read it back and compare. Any failure → `backup`, and nothing else happens.
  6. Write: create the folder if missing (`createdDir`). The temp file is `<dir>/.<name>.switchboard-<pid>-<random hex 6>.tmp`, opened `wx` with the original's mode (or the new-file mode). Write, `fsync`, close, `rename` over the real path, then `fsync` the folder. Any failure → remove the temp file if it's there, then return `write`, with the original untouched.
  7. Read back: the bytes must hash to `hashText(text)` and pass `checkText`'s syntax check. Otherwise → `write` (the backup is already there).
  8. `pruneBackups` keeps the newest 50 and every backup newer than `now - 30 days`. It never deletes `keep`, and never a name that doesn't match the pattern.
- **The hook setup:** `applyHookEdit(settingsPath: string, hookCmd: string, o: { backupsDir: string; now: Date }): Promise<ApplyResult>`. It reads the file, plans the edit, and calls `writeSettingsFile({ path, kind: 'claude-user', readOnly: false, format: 'json' }, after, hashText(original), { saveAnyway: true, backupsDir, rulePattern: null, now: () => o.now })`. `backupPath` is the result's `backup`. A refusal throws its `message`. `hookSetup`'s `hookApply` awaits it.

- [ ] **Step 1: Write the failing tests** (on a real temp folder, never `~`).
  - backup paths:
    - `backupName('settings.local.json', new Date('2026-11-21T14:03:07.123Z'))` is `settings.local.json.2026-11-21T14-03-07.123Z.bak`;
    - `stableId` is 16 lowercase hex characters, and the same for the same path;
    - after a save, the folder is mode 0700, the `.bak` and `path.txt` are 0600, and `path.txt` holds the real path. A 0644 original still gets a 0600 backup.
  - retention, with 60 backups over 90 days and `now` fixed:
    - 50 newest are kept, plus all from the last 30 days;
    - `keep` survives even when it would be pruned;
    - a `notes.txt` and a `settings.json.switchboard-backup-20261101T000000` in the same folder survive;
    - nothing outside the folder is touched.
  - `writeSettingsFile`:
    - **Review Focus 1:** a `baseHash` that doesn't match the file → `conflict`, and the file and backups folder are unchanged. `baseHash: null` while the file now exists → `conflict`.
    - **Review Focus 2:**
      - an `io.writeFile` that throws `ENOSPC` for the backup name → `backup`, the original unchanged, no temp file;
      - a backup that reads back different (an `io.readFile` stub for the backup path) → `backup`, nothing written;
      - an `io.writeFile` that writes half the bytes to the temp file, then throws `ENOSPC` → `write`, the original byte for byte, no `*.tmp` left, and one backup present;
      - an `io.rename` that throws → the original byte for byte, no `*.tmp` left.
    - **Review Focus 3:**
      - `settings.json` as a symlink to `dotfiles/claude-settings.json`: after a save, `lstat` still shows a symlink with the same target, the target has the new text, and the backup folder's id is `stableId(<target's real path>)`;
      - a missing file under a symlinked `.claude/` folder is created in the real folder.
    - read-only → `read-only`;
    - `{"a":1,}` in a `json` ref → `syntax` with `saveAnyway: true`; the same text in a `jsonc` ref writes;
    - `[]` in a Claude file → `shape`; `[]` in `keybindings.json` writes;
    - `{"permissions":{"allow":["Bash(echo $(date))"]}}` with the schema's pattern → `rule` with that rule, and with `saveAnyway: true` it writes, after the backup;
    - new files: `.claude/settings.local.json` → 0600 with `createdDir: true`; `.claude/settings.json` and `.mcp.json` → 0644; an existing 0640 file keeps 0640;
    - the text is written byte for byte (tabs, a missing final newline);
    - the result's `hash` equals `hashText` of the file after the write.
  - `listBackups`: a `claude-user` file with two data-folder backups and one `settings.json.switchboard-backup-20261121T151716` beside it gives three entries, newest first, with that one `older: true`. `readBackup` with a path not in the list rejects.
  - hook setup: `hookApply` leaves no `*.switchboard-backup-*` next to the file. Its `backupPath` is under `<backups>/claude-user/` and is mode 0600. The applied file is what `planHookEdit` gave.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings tests/unit/hooks`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `npm test && npm run test:e2e -- tests/e2e/hook-setup.spec.ts`. Expected: PASS. The hook-setup view still shows "Your old settings are saved at <path>" with the new path.
- [ ] **Step 5: Commit** with `feat(claude-settings): writeSettingsFile with 0600 backups in the data folder; the hook setup uses it`, then merge into `main` and run `npm run ship`.

### Task 4: The schema cache, the bundled copy and the refresh script

**Files:**
- Create:
  - `src/main/claude-settings/schema-cache.ts`;
  - `scripts/refresh-schema.mjs`;
  - `resources/schemas/claude-code-settings.json` and `resources/schemas/claude-code-settings.meta.json`, made by running the script once;
  - `tests/unit/claude-settings/schema-cache.test.ts` and `tests/integration/schema-fetch.int.test.ts`.
- Modify:
  - `electron-builder.yml`: `extraResources: [{ from: resources/schemas, to: schemas }]`;
  - `scripts/release.sh`: run `node scripts/refresh-schema.mjs` before the build, and commit the result in the version commit when it changed.

**Interfaces:**
- Produces:
  ```ts
  export type SchemaKind = 'claude-code-settings' | 'desktop-config' | 'project-mcp' | 'desktop-mcp';
  export class SchemaCache {
    constructor(o: { dir: string; bundledDir: string; url: string; catalogUrl: string; fetch?: typeof fetch; now?: () => number });
    /** The newer of the cached and bundled copies. Never throws; a broken cache falls back to the bundled copy. */
    current(): { schema: object; fetchedAt: number; source: 'cached' | 'bundled' };
    /** Fetches when the cache is older than SCHEMA_REFRESH_MS. Never throws. */
    refreshIfStale(): Promise<void>;
    /** Fetches now (Refresh schema). */
    refresh(): Promise<{ ok: boolean; fetchedAt: number }>;
    /** `$defs.permissionRule.pattern` of the current copy, else the bundled copy's, else null. */
    rulePattern(): RegExp | null;
    /** A schema found in the catalog for that kind, or null (none exists today, spec 3). */
    other(kind: Exclude<SchemaKind, 'claude-code-settings'>): object | null;
  }
  export const SCHEMA_REFRESH_MS = 86_400_000;
  ```
  - **Fetching:** `fetch(url, { redirect: 'follow', headers: etag ? { 'if-none-match': etag } : {}, signal: AbortSignal.timeout(10_000) })`.
    - A 304 updates `fetchedAt` only.
    - A 200 is kept only when it parses and has an object `properties`. It's written to a temp file and renamed into place, with the meta.
    - Anything else keeps what's there.
    - `url === ''` never fetches.
  - **The catalog:** at each successful refresh, fetch `catalogUrl`. For each kind, take the first entry whose `fileMatch` matches a sample path with `path.matchesGlob`:
    - `desktop-config`: `/x/Claude-3p/configLibrary/0f8e.json`;
    - `project-mcp`: `/x/.mcp.json`;
    - `desktop-mcp`: `/x/claude_desktop_config.json`.
    - Fetch its `url`, and cache it as `<dir>/<kind>.json`.
    - `claude-code-settings` itself is never replaced from the catalog.
- **The script:** `node scripts/refresh-schema.mjs` fetches the URL, following redirects. It fails (exit 1) unless the body parses, has `properties.permissions` and `$defs.permissionRule.pattern`, then writes both files under `resources/schemas/`, with `fetchedAt` as `Date.now()`.
- **The bundled folder at run time:** `join(process.resourcesPath, 'schemas')` when packaged, else `join(app.getAppPath(), 'resources/schemas')`.

- [ ] **Step 1: Write the failing tests.**
  - unit (fake `fetch`, temp folders, fixed `now`):
    - with no cache, `current()` is the bundled copy;
    - **offline:** a fetch that rejects keeps the bundled copy, and `refresh()` gives `{ ok: false }` without throwing;
    - a 200 with a newer `fetchedAt` makes `current().source === 'cached'`;
    - a 200 whose body isn't JSON, or has no `properties`, is ignored;
    - a 304 sends `if-none-match` with the stored ETag and only moves `fetchedAt`;
    - `refreshIfStale()` within 24 h doesn't call `fetch`;
    - `url: ''` never calls `fetch`;
    - `rulePattern()` matches `Bash(npm run build)`, `mcp__github__search_repositories` and `Read(//Users/me/secrets/**)`, and fails `Bash(echo $(date))` and `Frobnicate`;
    - a corrupt cache file falls back to the bundled copy;
    - a catalog with an entry `fileMatch: ['**/.mcp.json']` caches `project-mcp`, and `other('project-mcp')` returns it. A catalog with only `**/.claude/settings.json` leaves all three null.
  - integration (a local `node:http` server on a random port): `/old` answers 301 to `/new`, and `/new` answers 200 with an `ETag`. The cache follows to it, stores it, and the next `refresh()` sends `if-none-match` and gets a 304. With the server closed, `refresh()` is `{ ok: false }` and `current()` is unchanged.
  - the bundled copy: a unit test reads `resources/schemas/claude-code-settings.json` and asserts that `properties.attribution`, `properties.permissions` and `$defs.permissionRule.pattern` exist.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/schema-cache.test.ts && npx vitest run --config vitest.int.config.ts tests/integration/schema-fetch.int.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above. Then run `node scripts/refresh-schema.mjs` once to make the bundled copy, and commit it.
- [ ] **Step 4: Run** all the gates. Then run `npm run pack` and check that `dist/mac-arm64/Switchboard.app/Contents/Resources/schemas/claude-code-settings.json` exists. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): schema cache with ETag and redirects, a bundled copy, and its refresh script`, then merge into `main` and run `npm run ship`.

### Task 5: The rule matcher, prompt-worthy uses, and rejections in the parser

**Files:**
- Create:
  - `src/main/claude-settings/rules.ts`;
  - `tests/fixtures/transcript-permissions.jsonl`: scrubbed copies of real lines, with text and paths made neutral under `/Users/me/Projects/demo/api-7a`. It holds:
    - a typed user line with `"permissionMode":"default"`;
    - an assistant `tool_use` Bash `npm test`, and its result;
    - a Bash `npm publish`, and its rejection result, with the real rejection wording;
    - an `Edit` of `src/app.ts`, and its result;
    - a `WebFetch` of `https://docs.example.com/x`, and its result;
    - an `mcp__github__search_repositories` use, and its result;
    - a `Read` of `/etc/hosts`, and its result;
    - a user line with `"permissionMode":"bypassPermissions"`;
    - a Bash `git status && git diff` with no result;
  - `tests/unit/claude-settings/rules.test.ts`.
- Modify: `src/main/transcript/parse.ts` and `tests/unit/transcript/parse.test.ts`.

**Interfaces:**
- Produces, in `parse.ts`:
  - `TranscriptEntry.rejectedIds: string[]`: the `tool_use_id` of each `tool_result` block whose text (a string `content`, or the `text` of its text blocks) includes `REJECTED_TEXT`. The text itself isn't kept.
  - `TranscriptEntry.permissionMode?: string`: the line's `permissionMode` when it's a string.
  - `export const REJECTED_TEXT = "doesn't want to proceed with this tool use"`.
- Produces, in `rules.ts`:
  ```ts
  export interface ToolUseRecord {
    tool: string;
    command?: string;   // Bash, PowerShell
    path?: string;      // absolute: Read/Edit/Write/MultiEdit (file_path), NotebookEdit (notebook_path), Glob/Grep/LS (path)
    domain?: string;    // WebFetch: the URL's hostname
    arg?: string;       // Agent: subagent_type; Skill: skill
    outcome: 'ran' | 'rejected' | 'unknown';
    mode?: string;
    sessionId: string;
    ts: number;
  }
  export interface MatchCtx { project: string; home: string }
  export interface Lists { allow: string[]; deny: string[]; ask: string[] }
  export function toolUseRecord(u: ToolUse, cwd: string, outcome: ToolUseRecord['outcome'], mode: string | undefined, sessionId: string, ts: number): ToolUseRecord;
  export function listsOf(settings: unknown): Lists;          // only `permissions.allow/deny/ask`, strings only
  export function parseRule(rule: string): { tool: string; spec?: string } | null;
  export function ruleMatches(rule: string, use: ToolUseRecord, ctx: MatchCtx): boolean;
  export function anyRuleMatches(rules: string[], use: ToolUseRecord, ctx: MatchCtx): boolean;  // compound Bash: every part by some rule
  export function ruleCovers(a: string, b: string): boolean;  // every use b matches, a matches
  export function decide(use: ToolUseRecord, layers: { managed: Lists | null; local: Lists; project: Lists; user: Lists }, ctx: MatchCtx): 'deny' | 'ask' | 'allow' | null;
  export function promptWorthy(use: ToolUseRecord, ctx: MatchCtx): boolean;
  export function splitCompound(command: string): string[];
  ```
- **Matching** (spec 5.6). The builder confirms each form against `https://code.claude.com/docs/en/settings#permission-rule-syntax` before writing it, and records the date checked in a comment.
  - **A bare tool** (`Bash`) matches every use of it.
  - **Bash:**
    - no `*`: an exact command;
    - `P:*` and `P *` mean the same: the command `P`, or one starting with `P ` (a word boundary);
    - any other `*` matches any run of characters, empty included.
    - `ruleMatches` with a compound command (`&&`, `||`, `;`, `|` outside quotes) needs every part matched by that one rule. `anyRuleMatches` allows a different rule per part.
  - **Paths:** `//x` is absolute `/x`, `~/x` is under `ctx.home`, `/x` is under `ctx.project`, and `./x` or `x` is under `ctx.project`. A pattern with no `/` matches at any depth (gitignore-style). The test is `path.matchesGlob(use.path, absPattern)`.
  - `WebFetch(domain:x)` matches a hostname equal to `x`; `*.x` matches its subdomains.
  - `mcp__s` matches every `mcp__s__*` tool; `mcp__s__t` is exact.
  - `Agent(x)` and `Skill(x)` compare `arg`; `Skill(*)` matches every skill.
  - **`ruleCovers`:** the same tool, and either `a` has no specifier, or `a`'s pattern matches `b`'s specifier taken literally (with `b`'s `*` as a literal character that `a`'s `*` can match). `// ponytail: covering is approximate for patterns with several wildcards; it only feeds duplicate and covered checks, where a miss leaves a redundant rule in place.`
  - **`decide`:** deny in any layer wins, then ask, then allow. `null` means it would prompt.
- **Prompt-worthy** (spec 5.7):
  - These don't count: `Read`, `Glob`, `Grep` and `LS` whose `path` is inside `ctx.project`; `TodoWrite`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskOutput`, `TaskStop`, `TaskUpdate`, `ToolSearch`, `ExitPlanMode` and `Agent`.
  - The builder confirms this list against the "Permission required" column at `https://code.claude.com/docs/en/settings#tools-available-to-claude`, and records the date.
  - Everything else counts, including reads outside the project.

- [ ] **Step 1: Write the failing tests.**
  - parser:
    - on the fixture, the `npm publish` result line's `rejectedIds` holds that use's id, and every other line's is `[]`;
    - the typed line has `permissionMode === 'default'`, and the later one `bypassPermissions`;
    - `toolResultIds` is unchanged;
    - no `TranscriptEntry` field holds the rejection text.
  - matcher (pure, `ctx = { project: '/Users/me/Projects/demo/api-7a', home: '/Users/me' }`):
    - **exact:** `Bash(npm run build)` matches `npm run build` and not `npm run build:prod`;
    - **`:*`:** `Bash(git add:*)` matches `git add .` and `git add`, but not `git addx`;
    - **` *`:** `Bash(npm test *)` behaves like `Bash(npm test:*)`;
    - **wildcards:** `Bash(ls*)` matches `lsof`; `Bash(git * main)` matches `git push origin main` and not `git push origin dev`;
    - **compound:**
      - `Bash(git status:*)` alone doesn't match `git status && git diff`;
      - `anyRuleMatches(['Bash(git status:*)', 'Bash(git diff:*)'], …)` does;
      - `|` inside quotes doesn't split;
    - **paths:**
      - `Edit(/src/**/*.ts)` matches `<project>/src/a/b.ts`;
      - `Read(./.env)` matches `<project>/.env`;
      - `Read(~/Documents/*.pdf)` matches `/Users/me/Documents/x.pdf`;
      - `Read(//etc/**)` matches `/etc/hosts`;
      - `Edit(*.md)` matches `<project>/docs/a.md`;
    - **domains:** `WebFetch(domain:docs.example.com)` matches the fixture's use, and `WebFetch(domain:example.com)` doesn't;
    - **MCP:** `mcp__github` matches `mcp__github__search_repositories`; `mcp__github__create_issue` doesn't;
    - `Agent(Explore)` and `Skill(*)`;
    - **covers:** `ruleCovers('Bash(git:*)', 'Bash(git status:*)')`, `ruleCovers('Bash', 'Bash(x)')` and `ruleCovers('Edit(src/**)', 'Edit(src/a/**)')` are true; `ruleCovers('Bash(git status:*)', 'Bash(git:*)')` is false;
    - **decide:** a use allowed by the user file and denied by the local file is `deny`; ask beats allow; and a managed deny beats every allow;
    - **prompt-worthy:** a `Read` inside the project is false, a `Read` of `/etc/hosts` is true, `TodoWrite` is false, and `Bash` is true;
    - `listsOf({ permissions: { allow: ['Bash', 3], deny: 'x' }, env: { SECRET: 'y' } })` is `{ allow: ['Bash'], deny: [], ask: [] }`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/rules.test.ts tests/unit/transcript/parse.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `npm test`. Expected: PASS, with every existing parse test unchanged.
- [ ] **Step 5: Commit** with `feat(claude-settings): permission rule matcher; parser records rejections and permission modes`, then merge into `main` and run `npm run ship`.

### Task 6: The transcript scan in a worker thread, and insights.db

**Files:**
- Create:
  - `src/main/claude-settings/scan.ts`, `src/main/claude-settings/scan-worker.ts` and `src/main/claude-settings/insights-db.ts`;
  - `tests/unit/claude-settings/scan.test.ts`, `tests/unit/claude-settings/insights-db.test.ts` and `tests/integration/scan-worker.int.test.ts`.
- Modify: none outside these. The worker is imported with electron-vite's `?nodeWorker` suffix, so `electron.vite.config.ts` doesn't change.

**Interfaces:**
- Consumes `parseLine` (`rejectedIds`, `permissionMode`, `toolUses`, `toolResultIds`), and `toolUseRecord` and `ToolUseRecord` (T5).
- Produces, in `scan.ts`:
  ```ts
  export interface ScanResult {
    uses: ToolUseRecord[];
    files: { path: string; size: number; mtimeMs: number }[];
    oldest: number | null;
    sessions: number;
  }
  export function encodeFolder(p: string): string;            // Claude Code's: every non [a-zA-Z0-9] becomes '-'
  export function candidateDirs(projectsDir: string, folder: string): Promise<string[]>;
  export function scanProject(o: { projectsDir: string; folder: string; home: string }): Promise<ScanResult>;
  export function runScan(o: { projectsDir: string; folder: string; home: string }): Promise<ScanResult>;
  ```
  - `candidateDirs` gives the subfolders of `projectsDir` whose name is a prefix of `encodeFolder(folder)`, or has it as a prefix. That covers worktrees inside the project, and sessions started in a parent folder.
  - `scanProject` streams each `*.jsonl` there with `readline`.
    - It skips a line before `JSON.parse` unless it contains `"tool_use"`, `"tool_result"` or `"permissionMode"`.
    - It keeps only entries whose `cwd` equals `folder` or is inside it.
    - It tracks, per session, the latest user line's `permissionMode`.
    - It pairs each tool use with its result by id: rejected when the id is in `rejectedIds`, ran for any other result, and unknown with no result.
    - `oldest` is the earliest `ts` among the kept lines.
  - `runScan` runs `scanProject` in a `worker_threads` Worker made by `import createWorker from './scan-worker?nodeWorker'`, and resolves with its message. If the Worker fails to start, it runs `scanProject` in the main thread and logs `claude-settings: scan worker unavailable; scanning in the main thread` once. `// ponytail: the fallback keeps a packaged app whose worker can't load from the asar working, at the cost of blocking main during one scan.`
- Produces, in `insights-db.ts`, its own SQLite file (`paths.insightsDb`) at `user_version` 1:
  ```sql
  CREATE TABLE rule_history (file TEXT NOT NULL, rule TEXT NOT NULL, last_matched INTEGER NOT NULL, PRIMARY KEY (file, rule));
  CREATE TABLE scan_history (file TEXT PRIMARY KEY, since INTEGER NOT NULL);
  CREATE TABLE model_cache (project TEXT PRIMARY KEY, key TEXT NOT NULL, value TEXT NOT NULL);
  ```
  ```ts
  export class InsightsDb {
    constructor(file: string);
    history(file: string): { since: number | null; lastMatched: Record<string, number> };
    /** `since` only ever moves earlier; `last_matched` only later. */
    recordScan(file: string, oldest: number | null, matched: Record<string, number>): void;
    cached(project: string): { key: string; value: CachedRefinement } | null;
    setCached(project: string, key: string, value: CachedRefinement): void;
    close(): void;
  }
  export interface CachedRefinement { model: string; rules: { rule: string; list: 'allow' | 'deny'; risk: Risk; what: string }[]; summary?: string }
  ```
  - `Risk = 'low' | 'medium' | 'high'` is exported from `src/shared/claude-settings.ts`.
  - The file is mode 0600.
  - `setCached` refuses (throws) a `value` with any key other than `model`, `rules` and `summary`, or a rule with keys beyond `rule`, `list`, `risk` and `what`. That keeps commands out of the cache by construction.

- [ ] **Step 1: Write the failing tests.**
  - scan (a temp `projects` folder holding the T5 fixture under `encodeFolder(<tmp>/api-7a)`):
    - it gives the fixture's uses with outcomes `ran`, `rejected` and `unknown`, and modes `default` then `bypassPermissions`;
    - a transcript under the parent folder's encoding, whose lines have `cwd` `<tmp>/api-7a/wt`, is included;
    - a transcript for `<tmp>/api-7ab` (a prefix sibling) is read, but its lines are dropped by the `cwd` check;
    - a malformed line and an empty file are skipped;
    - `files` lists each file read with its size and `mtimeMs`;
    - **the huge-history case:** 40 transcripts of 5,000 lines each, mostly assistant text, take under 10 s through `runScan`. Meanwhile a `setInterval(…, 20)` in the test's thread never misses by more than 200 ms (the scan is off the main thread).
  - insights-db (temp file):
    - `recordScan` twice keeps the earlier `since` and the later `last_matched`;
    - `cached` round-trips;
    - `setCached` with `{ model, rules: [{ rule, list, risk, what, command: 'npm test' }] }` throws;
    - the file is mode 0600;
    - reopening keeps the rows.
  - integration: after `npm run build`, `runScan` from the built `out/main` code runs in a Worker. The test checks `threadId !== 0` reported through a test-only field `ScanResult.thread`, which is omitted from the type the service uses.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/scan.test.ts tests/unit/claude-settings/insights-db.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): transcript scan in a worker thread, and insights.db`, then merge into `main` and run `npm run ship`.

### Task 7: ClaudeSettingsService, its IPC, the file watcher and the schema in the editor

**Files:**
- Create:
  - `src/main/claude-settings/service.ts`;
  - `tests/unit/claude-settings/service.test.ts`.
- Modify:
  - `src/shared/ipc.ts`: `ClaudeFilesApi`, `CLAUDE_CHANNELS` and `CLAUDE_EVENT_CHANNEL`;
  - `src/preload/index.ts`: spread `CLAUDE_CHANNELS`, and add `onClaudeEvent`;
  - `src/renderer/env.d.ts`: `window.inbox` is `InboxApi & ReviewViewApi & ClaudeFilesApi`;
  - `src/main/ipc-handlers.ts`: `registerClaudeIpc(svc: ClaudeSettingsService): void`;
  - `src/main/index.ts`: build the service after `startCore()` for both the real Core and the FakeCore, with `sessions: async () => (await api.getSnapshot()).sessions`; call `registerClaudeIpc`; `svc.stop()` on quit;
  - `tests/e2e/app.ts`: `launchFake` passes through the env extras `claudeFixture` returns (T8).

**Interfaces:**
- Consumes `listSettingsFiles` and the providers (T2), `writeSettingsFile`, `listBackups` and `readBackup` (T3), `SchemaCache` (T4), and `hashText`.
- Produces, in `ipc.ts`:
  ```ts
  export interface OpenedFile {
    ref: SettingsFileRef;
    text: string | null;           // null: missing (the renderer shows `{}` or `[]` as a new buffer)
    hash: string | null;
    schema: object | null;
    schemaDate: number | null;     // the schema copy's fetchedAt
    rulePattern: string | null;    // its source, for the rule completion
  }
  export type ClaudeEvent = { kind: 'changed'; path: string; hash: string | null } | { kind: 'refined'; path: string };
  export interface ClaudeFilesApi {
    listSettingsFiles(): Promise<SettingsFileRef[]>;
    /** Reads the file and watches it until the next open or close. Refreshes the schema if it's over a day old (in the background). */
    openSettingsFile(path: string): Promise<OpenedFile>;
    closeSettingsFile(): Promise<void>;
    saveSettingsFile(path: string, text: string, baseHash: string | null, saveAnyway: boolean): Promise<WriteResult>;
    listBackups(path: string): Promise<BackupInfo[]>;
    readBackup(path: string, file: string): Promise<string>;
    refreshSchema(): Promise<{ ok: boolean; schemaDate: number }>;
    onClaudeEvent(cb: (e: ClaudeEvent) => void): () => void;
  }
  export const CLAUDE_CHANNELS: { [K in Exclude<keyof ClaudeFilesApi, 'onClaudeEvent'>]: `claude:${K}` };
  export const CLAUDE_EVENT_CHANNEL = 'claude:event';
  ```
- Produces, in `service.ts`:
  - `export class ClaudeSettingsService { constructor(o: { paths: AppPaths; sessions: () => Promise<Session[]>; schemas: SchemaCache; emit: (e: ClaudeEvent) => void; now?: () => Date }); readonly api: Omit<ClaudeFilesApi, 'onClaudeEvent'>; stop(): void }`.
  - **Untrusted paths:** every method that takes a `path` resolves it against a fresh `listSettingsFiles` (plus T13's Switchboard refs). A path not in it is refused: `saveSettingsFile` returns `{ ok: false, reason: 'not-listed' }`, and the reads reject.
  - **Schemas:** kinds `managed`, `claude-user`, `claude-project` and `claude-local` get `schemas.current()`. `claude-desktop`, `project-mcp` and `desktop-mcp` get `schemas.other(kind)`, which today is null. `rulePattern` is `schemas.rulePattern()?.source`.
  - **Saving:** `writeSettingsFile(ref, text, baseHash, { saveAnyway, backupsDir: paths.backupsDir, rulePattern: schemas.rulePattern() })`. Then it records the new hash as the watched file's known hash.
  - **Watching:**
    - `fs.watch(dirname(realpath))`, filtered to the file's name, debounced 200 ms.
    - On each event it hashes the file. When the hash differs from the last known one (loaded or saved), it records it and emits `{ kind: 'changed', path, hash }`.
    - Opening another file or closing stops the old watcher.
  - The service never logs a file's text. Errors are logged by path and `code` only.

- [ ] **Step 1: Write the failing tests** (`service.test.ts`, on a temp tree with `paths` from a temp `SWITCHBOARD_DATA_DIR`).
  - `openSettingsFile(<user settings>)` gives the text, its hash, a schema with `properties.attribution`, and a `rulePattern`. A `.mcp.json` gives `schema: null`.
  - **Untrusted paths:** `saveSettingsFile('/etc/hosts', …)` gives `not-listed` and writes nothing; `readBackup` with `../../x` rejects.
  - A save, then `listBackups`, lists the backup.
  - **Review Focus 1:**
    - after `openSettingsFile`, an external `fs.writeFileSync` to the file emits one `changed` event within 1 s, with the new hash;
    - a `saveSettingsFile` through the service emits none;
    - an external atomic replace (write a temp file, then rename over it, as Claude Code does) still emits one.
  - `closeSettingsFile` stops the events.
  - A spy on `console.log`, `console.warn` and `console.error` across a save of `{"env":{"TOKEN":"s3cret"}}` never sees `s3cret`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): settings service over claude:* IPC, with path checks and a file watcher`, then merge into `main` and run `npm run ship`.

### Task 8: The editor screen: the list, open, save, Save anyway, Create, read only, the gear and the sidebar

**Files:**
- Create:
  - `src/renderer/claude/list.ts`, `src/renderer/claude/problems.ts` and `src/renderer/claude/rule-complete.ts` (pure, no DOM);
  - `tests/unit/renderer/claude-list.test.ts`, `tests/unit/renderer/claude-problems.test.ts` and `tests/unit/renderer/claude-rule-complete.test.ts`;
  - `tests/e2e/claude-fixture.ts` and `tests/e2e/claude-editor.spec.ts`.
- Modify:
  - `src/renderer/views/claude-settings.ts`: replaces T1's shell;
  - `src/renderer/claude/monaco.ts`: registers the rule completion provider;
  - `src/renderer/router.ts`: `guardLeave`;
  - `src/renderer/views/sidebar.ts`: the "Claude settings" item, after "Ask detection";
  - `src/renderer/views/thread.ts`: the gear in the header after the bell and the trash, hidden when `s.machine !== 'local'`;
  - `styles.css`: a new `/* Claude settings */` block, with the mockup's classes (`.cs`, `.flist`, `.fgh`, `.frow`, `.phd`, `.tb`, `.pbr`, `.pcount`, `.plist`, `.bnr`, `.dlg`, `.hbtn.gear`).

**Interfaces:**
- Consumes `ClaudeFilesApi` (T7), `createJsonEditor` (T1), and `SettingsFileRef` and `WriteResult`.
- Produces, in `router.ts`: `export function guardLeave(fn: ((next: View) => boolean) | null): void`. `navigate(v)` calls `fn(v)` first, and when it returns false it doesn't navigate. The guard calls `navigate(v)` again itself after Save or Don't save.
- Produces, in `list.ts`:
  - `export interface FileGroup { heading: string; project?: { cwd: string; name: string; ended: boolean }; files: SettingsFileRef[] }`
  - `export function groupFiles(refs: SettingsFileRef[], q: string): FileGroup[]`. It matches `q`, case-insensitively, against the label, the path and the project's name. Groups left empty are dropped.
  - `export function pickProjectFile(refs: SettingsFileRef[], cwd: string): { path: string } | { project: string }`: `settings.local.json` if it exists, then `settings.json`, else the project.
- Produces, in `problems.ts`:
  - `export function problemState(o: { strict: boolean; jsonc: boolean; text: string; markers: Marker[] }): { syntax: Marker | null; errors: Marker[]; warnings: Marker[]; save: 'off' | 'save' | 'anyway' }`
  - The syntax error comes from the renderer's own parse: `JSON.parse` for strict files, `parseJsonc` (imported from `src/main/config/jsonc.ts`, which has no Node imports) for JSONC. It never relies on the markers.
  - With a syntax error, `save` is `'off'`. Otherwise, error markers make it `'anyway'`, and warnings alone leave `'save'`.
- Produces, in `rule-complete.ts`:
  - `export function ruleListAt(text: string, offset: number): 'allow' | 'deny' | 'ask' | null`. It is non-null when `offset` is inside a string that is an element of the top-level `permissions.<list>` array.
  - `export function toolNames(pattern: string): string[]`, the alternation inside the pattern's first group, in order. `mcp__` is added at the end.
  - The Monaco provider (trigger `"`) offers each name, plus `name(` when the schema allows a specifier, only where `ruleListAt` is non-null.
- Produces, in `views/claude-settings.ts`:
  - `registerView('claude', render)`;
  - `export function openClaude(t: { path?: string; project?: string }): void`;
  - `export function runClaudeCommand(id, args): boolean`:
    - `claude.editUserSettings` opens the `claude-user` ref;
    - `claude.editProjectSettings` uses `args.id`, or else the open session. It does nothing for a remote session, and otherwise calls `openClaude(pickProjectFile(…))`;
    - `claude.openSettingsFiles` opens `{}`;
    - `jsonEditor.save` saves;
  - `export function jsonEditorFocus(): boolean`;
  - `export interface OpenFile { ref: SettingsFileRef; opened: OpenedFile; baseHash: string | null; diskText: string | null; restoredFrom?: number; receipt?: { at: number; result: Extract<WriteResult, { ok: true }>; anyway: number }; banner?: string }` and `export let current: OpenFile | null`;
  - `export const panels: { right: ((root: HTMLElement, f: OpenFile) => string | null)[]; banners: ((f: OpenFile) => string)[] }`. T9 and T12 push into these with one line each, and the screen draws the right column from the first one that returns non-null.
- **Behaviour:**
  - **Opening a ref** calls `openSettingsFile`. A missing file opens a buffer holding `{}` (or `[]` for keybindings), with "New file." and `baseHash: null`. Strictness comes from `ref.format`, and read-only from `ref.readOnly`.
  - **Save** (the button, ⌘S, `jsonEditor.save`):
    - `'off'` does nothing;
    - `'anyway'` opens the dialog. Its "Save anyway" calls `saveSettingsFile(…, true)`, and "Refresh schema" calls `refreshSchema()`, re-opens the file's schema, waits for the markers, and redraws the dialog's list;
    - `'save'` calls `saveSettingsFile(…, false)`.
    - `ok` sets `baseHash` and `diskText`, and shows the receipt. Kinds `claude-desktop` and `desktop-mcp` also show the restart banner.
    - A refusal shows its `message` in the problems bar. A `rule` refusal opens the Save anyway dialog, listing `rules`. `conflict` is T9's bar; until T9, it shows the message.
  - **Revert** loads `diskText`.
  - **The problem count** toggles the list. Clicking a row calls `reveal(line, column)`.
  - **Unsaved changes:** while the buffer differs from `diskText` (or is new), `guardLeave` and selecting another file show the dialog. Save follows the same rules as above, and only navigates on `ok`.
  - The list is rebuilt on entering the view, and whenever a Snapshot has a session id the last build didn't have.

- [ ] **Step 1: Write the failing tests.**
  - unit:
    - `groupFiles`: the headings in order, with the project groups named after their agents. `q = 'local'` keeps only the `settings.local.json` rows. `q = 'api-7a'` keeps that project's three files.
    - `pickProjectFile`: local, then shared, then `{ project }`.
    - `problemState`:
      - `{"a":1,}` strict gives a syntax error with `save: 'off'`;
      - the same text as JSONC gives `'save'`;
      - a valid text with one error marker gives `'anyway'`;
      - a warning marker only gives `'save'`.
    - `ruleListAt`:
      - inside `"Bash` in `{"permissions":{"allow":["Bash` is `'allow'`;
      - inside a key is null;
      - inside `env`'s string values is null;
      - inside `deny` is `'deny'`.
    - `toolNames` on the schema's pattern starts `['Agent', 'Artifact', 'Bash', …]` and ends with `'mcp__'`.
  - e2e (`claude-editor.spec.ts`, on `claudeFixture()`):
    - `claudeFixture(o?: { managed?: boolean }): { fixture: string; env: Record<string, string>; root: string }`.
    - It writes a FakeCore fixture whose local sessions are `api-7a`, `web-b8`, `docs-91` and a trashed `old-3d`, with `cwd`s under `<root>/work/`.
    - It writes:
      - the user file `{ "permissions": { "allow": ["Bash(npm test:*)"] } }`;
      - `api-7a/.claude/settings.local.json`, holding allow `["Bash(git status)"]`;
      - `web-b8/.claude/settings.json`;
      - a Desktop `configLibrary` with "Default" (applied, file present) and "Work" (missing);
      - `claude_desktop_config.json` holding `{ "mcpServers": {} }`;
      - with `managed`, a managed file;
      - the T5 fixture transcript, under `<root>/projects/`, for `api-7a`.
    - Its `env` sets every `SWITCHBOARD_*` Claude path into `<root>`, `SWITCHBOARD_PROJECTS_DIR`, `SWITCHBOARD_SCHEMA_URL=''` and `SWITCHBOARD_INSIGHTS_OLLAMA_URL=http://127.0.0.1:9`.
    - The tests:
      - **From the palette's commands:** `executeCommand('claude.editUserSettings')` shows the user file's path in the toolbar. `claude.openSettingsFiles` shows "Pick a file on the left".
      - **From the gear:** on `api-7a`, the gear opens `settings.local.json`. On `docs-91` it shows "docs-91 has no Claude settings files yet" and the two Create buttons. On a remote session there's no gear.
      - **The sidebar's** "Claude settings" opens the list.
      - **The list:** the five headings; "ended" on `old-3d`'s group; "Applied" on Default; "Missing · Only you" and Create on `docs-91`'s rows; and the filter.
      - **Completion:**
        - typing `"attr` after `{` in the user file shows a suggestion "attribution";
        - inside `"allow": ["`, typing `Ba` offers `Bash`;
        - `defaultMode`'s value offers `acceptEdits`.
        - **Review Focus 4:** also no non-`file:` requests, and no CSP violations, during the session.
      - **Syntax:** a trailing comma makes the count "1 syntax error. Save is off until it's fixed.", and Save is disabled.
      - **Schema:**
        - adding `"Bash(echo $(date))"` to `allow` turns Save into "Save anyway…";
        - its dialog lists the error with its line;
        - "Save anyway" writes the file and a 0600 `.bak` under `<data>/backups/claude-user/`, and shows "Saved settings.json at HH:MM, with 1 schema problem, as you chose.";
        - no file other than `settings.json` is next to the original.
      - **Create:** on `docs-91`, "Create settings.local.json", type a rule, then Save. The file exists with mode 0600, `.claude/` was created, and the receipt says "There was nothing there to back up."
      - **Create `.mcp.json`:** Save makes it with mode 0644. The MCP banner shows, and there's no insights panel.
      - **Managed:** with `managed: true`, it shows the read-only banner, no Save, and typing changes nothing.
      - **Desktop:** saving "Default" and saving `claude_desktop_config.json` both show "Restart Claude Desktop for changes to apply."
      - **Unsaved:** edit, then click another file → "Save changes to settings.json?". Cancel stays put; Don't save moves on. Edit, then ⌘1 (or the sidebar's New session) → the same dialog.
- [ ] **Step 2: Run** `npx vitest run tests/unit/renderer/claude-*.test.ts && npm run build && npx playwright test --project=e2e tests/e2e/claude-editor.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above, with the mockup's `renderFiles`, `renderChrome` and `renderDialog` markup and classes. Delete T1's `window.__claudeSaves`.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): the editor screen with file list, schema completion, Save anyway and Create`, then merge into `main` and run `npm run ship`.

### Task 9: Previous versions, and changed on disk

**Files:**
- Create:
  - `src/renderer/claude/versions.ts` and `src/renderer/claude/disk.ts`;
  - `tests/e2e/claude-versions.spec.ts`.
- Modify:
  - `src/renderer/views/claude-settings.ts`: two lines, `panels.right.push(versionsPanel)` and `panels.banners.push(diskBanner)`, plus the `onClaudeEvent` subscription that calls `onDiskChange`;
  - `styles.css`: a `/* Previous versions */` block (`.vh`, `.vrow`, `.vfoot`, `.altb`, `.dgrid`).

**Interfaces:**
- Consumes `listBackups`, `readBackup`, `ClaudeEvent` and `JsonEditor.showDiff`/`closeDiff`, plus `OpenFile` and `panels` (T8).
- Produces:
  - `export function versionsPanel(root: HTMLElement, f: OpenFile): string | null`. It is non-null while the toolbar's Previous versions is pressed and the ref isn't read-only;
    - **View** shows the backup read-only, in a second Monaco model, with the "Viewing…" bar;
    - **Compare with current** opens the diff view (the backup against the file on disk);
    - **Restore** calls `applyText(backupText)` as one undoable edit and sets `restoredFrom`. "Undo restore" undoes it. Saving is the normal save.
  - `export function onDiskChange(e: ClaudeEvent): void`. For the open path, and when `e.hash !== f.baseHash`:
    - an unchanged buffer re-opens the file and `load`s it quietly;
    - a changed buffer sets `f.banner = 'changed'`, which draws the bar.
    - **Reload** re-opens and loads.
    - **Compare** shows the diff of the disk text against the buffer.
    - **Keep mine** sets `baseHash` to `e.hash`, then saves through the normal flow, so the version on disk is backed up first.
  - `export function diskBanner(f: OpenFile): string`.
  - A `conflict` save result shows the same bar.

- [ ] **Step 1: Write the failing tests** (on `claudeFixture()`).
  - **Previous versions:**
    - two saves of the user file give two rows, newest first, with their sizes;
    - with a `settings.json.switchboard-backup-20261121T151716` beside the user file, its row has "Older backup, next to the file";
    - View shows the older text read-only;
    - Compare with current shows a diff editor (`.monaco-diff-editor`);
    - Restore puts the backup's text in the buffer with "Restored from …", without writing. Then Save writes it, and adds one more backup holding the text it replaced.
    - With no backups: "No backups yet. Switchboard makes one each time it saves over this file."
  - **Review Focus 1:**
    - with `api-7a`'s `settings.local.json` open and unchanged, an external write in the test reloads the buffer with no bar;
    - edit the buffer, then write externally → "settings.local.json changed on disk";
    - Compare shows a diff;
    - Keep mine writes the buffer, and `<data>/backups/claude-local/*/` holds a backup equal to the external text;
    - Reload instead loads the external text;
    - the app's own save never shows the bar.
- [ ] **Step 2: Run** `npm run build && npx playwright test --project=e2e tests/e2e/claude-versions.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above, with the mockup's `versionsHtml` and `renderAlt` markup.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): previous versions (view, compare, restore) and the changed-on-disk bar`, then merge into `main` and run `npm run ship`.

### Task 10: Deterministic insights: project, user, prefix grouping, the risk floor and list edits

**Files:**
- Create:
  - `src/main/claude-settings/insights.ts` and `src/main/claude-settings/grouping.ts`;
  - `tests/unit/claude-settings/insights.test.ts` and `tests/unit/claude-settings/grouping.test.ts`.
- Modify: `src/main/config/jsonc.ts` (`editStringList`) and `tests/unit/config/jsonc.test.ts`.

**Interfaces:**
- Consumes everything in `rules.ts` (T5), and `ToolUseRecord`.
- Produces, in `jsonc.ts`: `export function editStringList(text: string, path: string[], op: { add?: string[]; remove?: string[] }): string`.
  - It removes every exact match, then appends each added string that isn't already there.
  - It creates the objects and the array along `path` when missing, with the file's indentation.
  - Every other byte stays, and the result parses with `JSON.parse` whenever the input did.
  - It throws on a broken file.
- Produces, in `src/shared/claude-settings.ts`:
  ```ts
  export type Risk = 'low' | 'medium' | 'high';
  export type Section = 'allow' | 'deny' | 'cleanup' | 'promote' | 'covered' | 'conflicts' | 'overridden';
  export interface Suggestion {
    key: string;                        // `${section}:${list}:${rule}`
    section: Section;
    action: 'add' | 'remove' | 'replace' | 'remove-from-projects' | 'open' | 'none';
    list: 'allow' | 'deny' | 'ask';
    rule: string;
    with?: string[];
    label?: 'Unused' | 'Duplicate' | 'Contradiction' | 'Wider than what ran' | 'Covered by user settings' | 'Covered by settings.json' | 'Overridden';
    reason?: string;
    uses?: number; sessions?: number; promptsSaved?: number; rejected?: number; blocksApproved?: number;
    risk?: Risk; what?: string; wide?: boolean;
    projects?: string[];
    targets?: { path: string; line: number; rule: string; hash: string }[];
  }
  export interface Insights {
    scope: 'project' | 'user';
    banner?: string;
    sessions?: number;
    since?: number | null;
    coverage?: { rules: number; pct: number; current: number };
    grouping: { by: 'model'; model: string; refining: boolean } | { by: 'prefix' };
    summary?: string;
    suggestions: Suggestion[];
  }
  ```
- Produces, in `grouping.ts`:
  - `export type RuleForm = ':*' | ' *'`;
  - `export function ruleForm(l: Lists): RuleForm`: the form used most in `l`; a tie, or neither, gives `':*'`;
  - `export interface Proposal { rule: string; list: 'allow' | 'deny'; covers: number[]; risk?: Risk; what?: string }`;
  - `export function prefixGroup(uses: ToolUseRecord[], form: RuleForm, ctx: MatchCtx): Proposal[]`, built as follows:
    - **Bash:** the first word, plus the second when it matches `/^[a-z][a-z0-9-]*$/` (a subcommand, not a flag or a path);
    - **paths:** the deepest common folder of each tool's paths, as `Tool(<rel>/**)` inside the project, or `Tool(//<abs>/**)` outside it;
    - **WebFetch:** one rule per domain;
    - **MCP:** one rule per tool;
    - `Agent` and `Skill` by `arg`.
    - `covers` holds the indexes of the uses each rule takes;
  - `export function riskFloor(rule: string, ctx: MatchCtx): Risk`:
    - **high** for Bash whose first word is one of `bash`, `sh`, `zsh`, `python`, `python3`, `node`, `npx`, `eval`, `env`, `xargs`, `sudo`, `curl`, `wget`, `ssh`, `scp` or `rm`;
    - **high** for `Edit`, `Write`, `MultiEdit` or `NotebookEdit` whose pattern resolves outside `ctx.project`;
    - else **medium** for any `*`;
    - else **low**;
  - `export function neverSuggest(rule: string): boolean`. It is true for:
    - a bare `Bash`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit` or `WebFetch`;
    - `Bash(*)`, `Bash(:*)` and `Bash( *)`;
    - any path rule whose pattern is only `**`, `/**`, `//**`, `~/**` or `./**`;
    - any whole-server `mcp__<server>` (Switchboard can't see a server's tools);
  - `export function whatItAllows(rule: string): string`, the template line without a model, for example "Lets Claude run any command starting with npm test." or "Lets Claude edit files under src/.".
- Produces, in `insights.ts`:
  - `export const UNUSED_DAYS = 90`;
  - `export function projectInsights(o: { kind: 'claude-project' | 'claude-local'; text: string; layers: { managed: Lists | null; managedOnly: boolean; user: Lists; project: Lists; local: Lists }; uses: ToolUseRecord[]; proposals: Proposal[]; history: { since: number | null; lastMatched: Record<string, number> }; ctx: MatchCtx; now: number }): Insights`
  - `export function userInsights(o: { text: string; projectFiles: { path: string; project: string; text: string; hash: string }[]; managed: Lists | null; managedOnly: boolean }): Insights`. It reads only `listsOf(JSON.parse(text))` of each file.
  - `export function lineOfRule(text: string, list: string, rule: string): number`.
- **The rules** (spec 5.6–5.9), in order:
  - With `managedOnly`, the result is just `banner: "Your organisation's rules are the only ones Claude uses here."` and no suggestions.
  - The file's own lists come from `listsOf(JSON.parse(text))`; the layer for this file is replaced by them.
  - **Allow:** `approved` uses are prompt-worthy, `outcome === 'ran'`, and have `decide(...) === null`.
    - Each proposal with `list: 'allow'` keeps only its `covers` within `approved`.
    - It is dropped when `neverSuggest`, when it matches any `rejected` use, when it overlaps a managed deny, or when it ends with no `covers`.
    - `promptsSaved = uses = covers.length`, `sessions` counts the distinct `sessionId`s, `risk` is the higher of the proposal's risk and `riskFloor`, and `wide` is set when the rule has a `*`.
    - Sorted by `promptsSaved`, descending.
  - **Coverage:**
    - `current` is the share of prompt-worthy ran uses that the existing layers allow;
    - `pct` is the share that the existing layers plus every allow suggestion would allow;
    - both are integers from `Math.round`, and 0 when there are no uses;
    - `rules` is the number of allow suggestions.
  - **Deny:**
    - `rejected` uses are grouped by `prefixGroup`, then narrowed: a group's rule is offered only when it would block 0 approved uses (`blocksApproved: 0`);
    - otherwise, each distinct rejected command is offered as `Bash(<exact>)`, with the wider rule and its count in `reason`;
    - a deny suggestion already covered by any deny is dropped.
  - **Clean-up**, for each rule in the file's `allow` (and `deny` and `ask` for duplicates):
    - **Duplicate:** listed twice, or `ruleCovers` by another rule in the same list → Remove;
    - **Contradiction:** an allow that `ruleCovers` either way with a deny or ask in any layer → Remove;
    - **Overridden:** an allow that a managed deny covers → Remove;
    - **Covered by user settings:** a user allow `ruleCovers` it → Remove;
    - **Covered by settings.json:** in a `claude-local` file, a project `settings.json` allow covers it → Remove;
    - **Wider than what ran:** an allow with `*` whose ran matches number 2 or more, and whose `prefixGroup` at the file's form gives rules that are all strictly narrower (`ruleCovers(rule, r) && !ruleCovers(r, rule)`) → Replace with those;
    - **Unused:** no `lastMatched` within `UNUSED_DAYS`, and none in this scan → Remove. Its reason is "No use in the last N days (history starts <date>)." when `since` is under 90 days old, else "No use in the last 90 days.".
    - Each rule gets only the first label that applies, in that order.
  - **User, promote:** a rule in the allow (or deny) list of files from 3 or more distinct projects, comparing rules after replacing a trailing `:*` with ` *`. It is suggested when the user file has no equal rule, and isn't blocked by a managed deny. `projects` names them, and the suggested string is the form most of them use.
  - **User, covered:** each saved user rule, with every project rule in the same list it `ruleCovers`, gives `action: 'remove-from-projects'`, with `targets` (the path, `lineOfRule`, the rule and that file's hash).
  - **User, conflicts:** a user allow against a project deny (either covering), or an allow against a deny in the user file itself. `action: 'open'` (Open that file), and the reason "Deny wins".
  - **User, overridden:** a user allow that a managed deny covers → Remove.

- [ ] **Step 1: Write the failing tests** (pure, with built `ToolUseRecord`s and `ctx` under `/Users/me/Projects/demo/api-7a`).
  - `editStringList`:
    - on `{}`, adding `Bash(x)` at `['permissions', 'allow']` gives text that `JSON.parse`s to `{ permissions: { allow: ['Bash(x)'] } }`;
    - on a file with `"env": {…}` before `permissions`, the `env` bytes are unchanged;
    - removing the last element leaves `"allow": []`;
    - adding an existing rule changes nothing;
    - four-space indentation is kept;
    - `[` at the top level throws.
  - grouping:
    - `npm test` ×3 and `npm run lint` ×2 give `Bash(npm test:*)` (covers 3) and `Bash(npm run:*)` (covers 2); with form `' *'`, `Bash(npm test *)`;
    - `ls -la` gives `Bash(ls:*)`;
    - edits of `src/a/x.ts` and `src/b/y.ts` give `Edit(src/**)`;
    - two domains give two `WebFetch(domain:…)` rules;
    - `riskFloor`: `Bash(curl:*)` is high, `Bash(npm test:*)` is medium, `Bash(npm test)` is low, and `Edit(//etc/**)` is high;
    - `neverSuggest`: `Bash`, `Bash(*)`, `Edit(**)` and `mcp__github` are true; `Bash(npm test:*)` is false;
    - `ruleForm`: a file with two `:*` rules and one ` *` gives `':*'`.
  - project insights:
    - **allow:** 41 `npm test` uses in 6 sessions give one suggestion with `uses: 41`, `sessions: 6`, `promptsSaved: 41` and `risk: 'medium'`. With the user file allowing `Bash(npm test:*)`, there's no suggestion, and they count toward `current`;
    - **coverage:** with 10 ran prompt-worthy uses, 4 already allowed and 5 covered by suggestions, `current: 40` and `pct: 90`;
    - **prompt-worthy:** a project `Read` never counts; an outside `Read` does;
    - **deny:** `npm publish` rejected twice gives `Bash(npm publish:*)` with `blocksApproved: 0`. With an approved `npm publish --dry-run` too, it offers `Bash(npm publish)` instead, with the reason naming the wider rule's 1 blocked use;
    - **each clean-up label**, one case each, including `Bash(git:*)` with only `git status` and `git diff` run → Replace with `Bash(git status:*)` and `Bash(git diff:*)`;
    - **unused:** with `since` 20 days ago, the reason is "No use in the last 20 days (history starts <date>).";
    - **managed:** a managed deny of `Bash(npm:*)` drops the `npm test` allow suggestion, and flags an existing `Bash(npm run:*)` allow as Overridden;
    - `managedOnly` gives the banner and no suggestions.
  - user insights:
    - **promote:** `Bash(npm test:*)` in 2 projects and `Bash(npm test *)` in a third give one promote naming all 3. In 2 projects only, none. With the user file already holding it, none;
    - **covered:** a saved user `Bash(npm test:*)` and two project files holding it give `remove-from-projects` with 2 targets and correct lines;
    - **conflicts:** a user allow `Bash(rm:*)` and a project deny `Bash(rm -rf:*)` give one conflict;
    - **secrets:** a project file with `env: { TOKEN: 's3cret' }` and `mcpServers` gives a result whose `JSON.stringify` doesn't contain `s3cret` or `mcpServers`.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/insights.test.ts tests/unit/claude-settings/grouping.test.ts tests/unit/config/jsonc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): deterministic permission insights, prefix grouping and the risk floor`, then merge into `main` and run `npm run ship`.

### Task 11: The local model: choice, prompt, checks, cache and background refinement

**Files:**
- Create:
  - `src/main/claude-settings/model.ts`;
  - `tests/unit/claude-settings/model.test.ts` and `tests/integration/insights-ollama.int.test.ts`.
- Modify:
  - `src/shared/types.ts` (`Settings.claude: { insights: { model?: string } }`), `src/shared/defaults.ts` (`claude: { insights: {} }`);
  - `src/main/config/schema.ts`: `spec('claude.insights.model', 'string', 'Claude settings', "The local Ollama model that groups permission insights. Empty: the ask-detection model if it's local, else qwen3.")`;
  - `src/main/asks/classifier.ts`: export `jsonObjects(text: string): Generator<unknown>`, the `<think>`-stripping, string-aware object scan that `parseVerdict` already does. `parseVerdict` then uses it.

**Interfaces:**
- Consumes `Proposal`, `riskFloor`, `neverSuggest` and `prefixGroup` (T10), `ruleMatches` (T5), `InsightsDb` and `CachedRefinement` (T6), `MessagesClient`, `OLLAMA_URL`, `ollamaSetup`, `RECOMMENDED_MODEL` and `sameModel`.
- Produces:
  ```ts
  export const INSIGHTS_MAX_USES = 300, INSIGHTS_TIMEOUT_MS = 60_000, MODEL_TEXT_MAX = 140;
  export function localOllamaUrl(env?: NodeJS.ProcessEnv): string;
  export function insightsClient(baseUrl?: string): MessagesClient;   // new Anthropic({ baseURL, apiKey: 'ollama' })
  export function pickInsightsModel(s: Settings, available: string[]): string | null;
  export interface DistinctUse { tool: string; value: string; count: number }   // value: command, project-relative path, domain, or arg
  export function distinctUses(uses: ToolUseRecord[], ctx: MatchCtx): DistinctUse[];   // most frequent first, at most INSIGHTS_MAX_USES
  export interface RawProposal { rule: unknown; covers: unknown; risk: unknown; what: unknown }
  export function parseRefinement(text: string): { proposals: RawProposal[]; summary?: string } | null;
  export function checkProposals(raw: RawProposal[], o: { distinct: DistinctUse[]; uses: ToolUseRecord[]; managedDeny: string[]; rulePattern: RegExp | null; ctx: MatchCtx }): Proposal[];
  export function refine(o: { client: MessagesClient; model: string; distinct: DistinctUse[]; signal?: AbortSignal }): Promise<{ proposals: RawProposal[]; summary?: string }>;
  export function cacheKey(model: string, files: { path: string; size: number; mtimeMs: number }[]): string;
  export class InsightsRefiner {
    constructor(o: { db: InsightsDb; client: () => MessagesClient; available: () => Promise<string[]>; settings: () => Settings; onRefined: (project: string) => void });
    /** Cached and fresh: the checked proposals. Stale or missing: starts one background refine for the project (never two at once) and returns null. */
    proposals(project: string, scan: ScanResult, o: { managedDeny: string[]; rulePattern: RegExp | null; ctx: MatchCtx }): Promise<{ model: string | null; refining: boolean; proposals: Proposal[] | null; summary?: string }>;
  }
  ```
- **The rules** (spec 5.10):
  - `localOllamaUrl` returns `SWITCHBOARD_INSIGHTS_OLLAMA_URL` when it parses as a URL with hostname `127.0.0.1`, `localhost` or `::1`. Otherwise it returns `OLLAMA_URL`, except that with `SWITCHBOARD_DATA_DIR` set (a test) and no valid override it returns `http://127.0.0.1:9`, so no test ever reaches a real model.
  - `pickInsightsModel`:
    - `s.claude.insights.model` when set;
    - else `s.classifier.model` when `s.classifier.provider === 'ollama'` and it's in `available`;
    - else `RECOMMENDED_MODEL.model` when it's in `available` (`sameModel`);
    - else null.
  - `refine` sends one `messages.create` with `{ model, max_tokens: 4096, thinking: { type: 'disabled' }, system, messages: [{ role: 'user', content: JSON.stringify(distinct) }] }`, under a 60 s `AbortController` timer.
    - `system` asks for only `{"proposals":[{"rule","covers":[indexes],"risk":"low|medium|high","what":"..."}],"summary":"..."}`. It explains the rule forms and the too-wide example from the spec (`Bash(npm:*)` for `npm test` and `npm run lint` is too wide).
    - The input is only `distinct`. Never a settings file, never `env`, never an MCP file.
  - `parseRefinement` takes the first value from `jsonObjects` with an array `proposals`.
  - `checkProposals` drops a proposal when:
    - `rule` isn't a string, or fails `rulePattern`;
    - it is `neverSuggest`;
    - after keeping only its `covers` indexes that `ruleMatches` against `distinct[i]` (as a use), none are left;
    - it `ruleMatches` any rejected use in `uses`, or `ruleCovers` either way with a managed deny.
    - Otherwise `risk` is the higher of a valid model risk and `riskFloor`. `what` is a string cut to `MODEL_TEXT_MAX`, or else `whatItAllows(rule)`. `covers` is mapped back to the indexes of the matching uses in `uses`.
  - The distinct uses that no checked proposal covers, and those past the first 300, go to `prefixGroup` and are appended.
  - `InsightsRefiner`:
    - with no model, it returns `{ model: null, refining: false, proposals: null }`;
    - when the cache key matches, it re-runs `checkProposals` on the cached rules (never trusting the cache) and returns them;
    - otherwise it starts `refine` in the background, stores `CachedRefinement` (rules, risk, `what` and summary only), and calls `onRefined`;
    - a failed or timed-out call stores nothing, and the deterministic results stay.

- [ ] **Step 1: Write the failing tests.**
  - unit (a stub `MessagesClient` that returns set text):
    - `localOllamaUrl({ SWITCHBOARD_INSIGHTS_OLLAMA_URL: 'http://127.0.0.1:5555' })` gives that; `'http://gpu-box:11434'` gives `OLLAMA_URL`; `{ SWITCHBOARD_DATA_DIR: '/tmp/x' }` alone gives `http://127.0.0.1:9`;
    - **local only:** with `classifier: { provider: 'bedrock' }`, the refiner's client's `baseURL` is the local Ollama URL, and `pickInsightsModel` with `available: ['qwen3:latest']` gives `qwen3`;
    - `pickInsightsModel`: the setting wins; then the local classifier model; then qwen3; with nothing available, null;
    - the stub sees `thinking: { type: 'disabled' }`, and a user message whose content `JSON.parse`s to the distinct list. With a project file holding `env.TOKEN = 's3cret'` and a `.mcp.json` beside it, no request body contains `s3cret` or `mcpServers`;
    - `distinctUses` with 400 distinct commands gives 300, most frequent first;
    - `parseRefinement` reads a reply wrapped in `<think>…</think>` and a code fence;
    - **Review Focus 5:**
      - `Bash(npm:*)` claiming `npm test` and `npm run lint`, while `npm publish` was rejected → dropped;
      - `Bash(*)` → dropped;
      - `Bash(npm test:*)` claiming the `npm run lint` index too → kept, covering only `npm test`;
      - `Bash(git push:*)` claiming only `npm test` → dropped (no claims left);
      - `Bash(echo $(date))` → dropped by the rule pattern;
      - `Bash(curl:*)` with `risk: 'low'` → `high`;
      - a `Bash(npm run:*)` overlapping the managed deny `Bash(npm:*)` → dropped;
      - a 500-character `what` is cut to 140;
      - a `what` holding `<img src=x>` comes back as the same string (the renderer escapes it, T12);
    - the refiner: a stale key starts exactly one refine for two quick calls. On success the cache holds no key named `command`, and `onRefined('…')` fires once. A rejecting client leaves the cache empty.
  - integration (Testcontainers `ollama/ollama`, pinned to the newest release tag when the task runs (never `latest`), with `qwen3:0.6b` pulled in the container and the mapped port on `127.0.0.1`):
    - `refine` plus `checkProposals` on 20 synthetic uses (`npm test` ×8, `npm run lint` ×5, `git status` ×4, `ls -la` ×3) gives checked proposals covering at least 10 of the uses. Every returned rule `ruleMatches` its uses;
    - after `container.stop()`, `InsightsRefiner.proposals` returns the cached result or `refining: false` without throwing, and a fresh key with no server falls back to `null` proposals;
    - The test takes up to 10 minutes on a cold image cache, so its `testTimeout` is 600 000.
- [ ] **Step 2: Run** `npx vitest run tests/unit/claude-settings/model.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** all the gates, and `npx vitest run --config vitest.int.config.ts tests/integration/insights-ollama.int.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): local-only model grouping with checked output, a risk floor and a per-project cache`, then merge into `main` and run `npm run ship`.

### Task 12: The insights panel: suggestions on the buffer, Undo, examples, and Remove from N projects

**Files:**
- Create:
  - `src/renderer/claude/insights-panel.ts`;
  - `tests/e2e/claude-insights.spec.ts`.
- Modify:
  - `src/shared/ipc.ts`, `src/preload/index.ts` (through `CLAUDE_CHANNELS`), and `src/main/claude-settings/service.ts`: three methods;
  - `src/main/index.ts`: build an `InsightsDb` and an `InsightsRefiner` for the service. Its `emit` sends `refined` events. `available` comes from `ollamaSetup(undefined, { baseUrl: localOllamaUrl() })`'s `models`;
  - `src/renderer/views/claude-settings.ts`: one line, `panels.right.push(insightsPanel)`;
  - `styles.css`: an `/* Insights */` block, with the mockup's `.ih`, `.ihk`, `.ihs`, `.cov`, `.cov2`, `.msum`, `.model`, `.isec`, `.isub`, `.ic`, `.ir`, `.im`, `.iw`, `.iwide`, `.risk`, `.ex` and `.inone`.

**Interfaces:**
- Consumes `projectInsights` and `userInsights` (T10), `InsightsRefiner` (T11), `runScan` and `InsightsDb` (T6), `editStringList` (T10), `JsonEditor.applyText` (T1), and `OpenFile` and `panels` (T8).
- Produces, in `ClaudeFilesApi`:
  - `getInsights(path: string, text: string): Promise<Insights | null>`.
    - It is null for any kind but `claude-user`, `claude-project` and `claude-local`, and when `text` doesn't `JSON.parse`.
    - **For project files**, the first call on each open runs `runScan` for the project. Later calls during the same open reuse that scan. It calls `db.recordScan(path, scan.oldest, matched)`, where `matched` holds each existing rule's latest matching use. It reads the project's other file, the user file and the managed file through `listsOf` only, and gets proposals from the refiner (falling back to `prefixGroup`), then calls `projectInsights`.
    - **For the user file**, it calls `userInsights` over every listed project's two files.
  - `insightExamples(path: string, rule: string, outcome: 'ran' | 'rejected'): Promise<string[]>`. It runs a fresh `runScan` (live, never cached), and returns up to `EXAMPLES_MAX` distinct commands, project-relative paths or domains that `ruleMatches` with that outcome.
  - `removeRuleFromProjects(rule: string, list: 'allow' | 'deny', targets: { path: string; hash: string }[]): Promise<{ path: string; result: WriteResult }[]>`. For each target, it reads the file, applies `editStringList(text, ['permissions', list], { remove: [rule] })`, and writes through `writeSettingsFile` with `baseHash` = the target's hash. A file changed since then gets `conflict` and isn't written.
- Produces, in `insights-panel.ts`:
  - `export function insightsPanel(root: HTMLElement, f: OpenFile): string | null`. It is non-null for the three kinds;
  - `export function applySuggestion(f: OpenFile, s: Suggestion): void`:
    - `add` → `editStringList(text, ['permissions', s.list], { add: [s.rule] })`;
    - `remove` → `{ remove: [s.rule] }`;
    - `replace` → `{ remove: [s.rule], add: s.with }`;
    - each through `editor.applyText(next)`, as one undoable edit.
    - It records `applied.set(s.key, { label, rule, inverse })`. **Undo** applies the inverse op.
    - Disabled, with "Fix the JSON errors to apply suggestions.", while `problemState().syntax` is set.
  - The panel recomputes 300 ms after the last edit, and after every save, by calling `getInsights(path, editor.text())`. A `refined` event for the open path recomputes at once.
  - All model text (`what`, `summary`) is inserted with `esc()` only, never as Markdown or HTML.
  - "Set up a local model for smarter grouping" navigates to `{ kind: 'asks' }`, the screen holding the local-model setup card (main spec 6.4.1).
  - "Remove from N projects" opens the listed confirm (each file's agent, line and rule). Confirm calls `removeRuleFromProjects`, then reports each file's result.

- [ ] **Step 1: Write the failing tests** (on `claudeFixture()`, with no Ollama: `SWITCHBOARD_INSIGHTS_OLLAMA_URL=http://127.0.0.1:9`).
  - **The project panel:** `api-7a`'s `settings.local.json` shows "Permission insights", "Grouped without a local model.", and a suggestion `Bash(npm test:*)` with its counts. The coverage line reads "These N rules cover X% of what ran here.".
  - **Add to allow:**
    - it changes the buffer, and the card shows "Added to allow" with "Unsaved: in the editor only, until you save.";
    - the file on disk is unchanged;
    - ⌘Z in the editor removes it;
    - Undo on the card also removes it;
    - after Save, the file has the rule, and the suggestion is gone.
  - **Wide rules:** the wildcard suggestion shows "Also allows commands that never ran here." and a `medium` or `high` risk, never "safe".
  - **Deny:** `Bash(npm publish)` shows under deny with "would have blocked 0 approved uses".
  - **Show uses** lists `npm test`, with "Read just now from this folder's transcripts.".
  - **Syntax:** with a trailing comma, the actions are disabled with "Fix the JSON errors to apply suggestions.".
  - **The user panel:**
    - with `api-7a`, `web-b8` and `docs-91` each holding `Bash(git status:*)`, opening the user file shows it under "Promote to your user settings", with the three names;
    - Add to allow, then Save, shows it under "Covered by your user rules" with "Remove from 3 projects";
    - its dialog lists 3 files with their lines, and confirming writes each, with one backup per file under `<data>/backups/claude-local/` or `claude-project/`;
    - the open buffer isn't touched.
  - **No insights for MCP and Desktop:** `.mcp.json`, Default and `claude_desktop_config.json` show no panel.
  - **Managed only:** with a managed file holding `allowManagedPermissionRulesOnly: true`, the panel shows only "Your organisation's rules are the only ones Claude uses here.".
  - **The fallback card:** "Set up a local model for smarter grouping" opens Ask detection.
  - **Escaping:** with a cached refinement in `insights.db` whose `what` is `<img src=x onerror=alert(1)>`, the card's text shows that string literally, and the DOM has no `img`.
- [ ] **Step 2: Run** `npm run build && npx playwright test --project=e2e tests/e2e/claude-insights.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above, with the mockup's `projIns`, `userIns`, `doneCard` and `exList` markup.
- [ ] **Step 4: Run** all the gates, plus `npx playwright test --project=accept tests/acceptance/claude-settings.accept.spec.ts`. Expected: PASS, so A1 goes green.
- [ ] **Step 5: Commit** with `feat(claude-settings): the insights panel, applied to the buffer, with Remove from N projects`, then merge into `main` and run `npm run ship`.

### Task 13: Switchboard's own settings.json and keybindings.json in the editor

**Files:**
- Create: `tests/e2e/claude-switchboard-files.spec.ts` and `tests/unit/config/json-schemas.test.ts`.
- Modify:
  - `src/main/commands/claude.ts`: `CLAUDE_COMMANDS` gains `settings.openJson` and `keybindings.openJson`;
  - `src/main/claude-settings/files.ts`: `switchboardProvider(o: { paths: AppPaths; specs: SettingSpec[]; commands: () => Promise<CommandInfo[]> }): SettingsProvider`. It gives two refs, kind `switchboard`, scope `switchboard`, format `jsonc`. They aren't shown in the list, but the service accepts them;
  - `src/main/config/schema.ts`: `settingsJsonSchema` and `keybindingsJsonSchema`;
  - `src/main/claude-settings/service.ts`: the Switchboard refs join the allowed paths, and get those schemas;
  - `src/renderer/views/claude-settings.ts`: `runClaudeCommand` handles the two ids. The view opens a Switchboard ref with no list column and no insights;
  - Task 4 and Task 6 files only if they are already merged (see "Where this plan meets…").

**Interfaces:**
- Produces:
  - `export function settingsJsonSchema(specs: SettingSpec[]): object`. It is draft-07, with `type: 'object'`, one property per spec id (its JSON type from `type`, its `enum`, its `description`, and `default` when defined), and `additionalProperties: true`, so an unknown key isn't a schema error. SettingsStore already warns about it.
  - `export function keybindingsJsonSchema(ids: string[]): object`: an array of `{ key: string (required), command: string (required; enum of ids and '-' + id), when?: string, args?: any }`.
  - `settings.openJson` opens `paths.settingsFile`, a missing one as `{}`. `keybindings.openJson` opens `paths.keybindingsFile`, a missing one as `[]`. Saves go through `writeSettingsFile` with kind `switchboard` and `parseJsonc`.

- [ ] **Step 1: Write the failing tests.**
  - unit:
    - `settingsJsonSchema(BUILTIN_SETTINGS)` has `properties['notify.soundsOn'].type === 'boolean'`, the enum of `classifier.provider`, and `properties['claude.insights.model']`;
    - `keybindingsJsonSchema(['app.showCommands'])` accepts `-app.showCommands` in its enum;
    - `registerClaudeCommands` now registers six ids.
  - e2e (FakeCore, with the user dir in the temp data folder):
    - `executeCommand('settings.openJson')` opens `settings.json` with comments allowed: `// note` gives no syntax error;
    - typing `"notify.so` offers `notify.soundsOn`;
    - Save writes the file and a backup under `<data>/backups/switchboard/`;
    - `keybindings.openJson` on a missing file opens `[]` as a new file, and Save creates it;
    - `"command": "nope"` gives one schema problem and "Save anyway…";
    - neither file appears in the Claude settings list.
  - If Task 6 is merged: its config notice button opens this editor, and `open -t` is never run (the runner stub records no `open` call).
- [ ] **Step 2: Run** `npx vitest run tests/unit/config/json-schemas.test.ts tests/unit/commands/claude.test.ts && npm run build && npx playwright test --project=e2e tests/e2e/claude-switchboard-files.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** all the gates. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(claude-settings): Open Settings (JSON) and Open Keybindings (JSON) use the built-in editor`, then merge into `main` and run `npm run ship`.

## Execution waves

Each task runs as its own subagent on its own branch from `main`. One reviewer gates each wave before the next starts. Merges into `main` go one at a time, from the repo root, and each ends with `npm run ship` (it takes `/tmp/switchboard-ship.lock`, so two ships never overlap).

- **W1:** A1, T1, T2 and T5, in parallel.
  - A1 touches only `tests/acceptance/`.
  - T1 owns `package.json`, `index.html`, `router.ts`, the renderer shell and `commands/claude.ts`, plus one constructor line each in `core.ts` and `fake-core.ts`.
  - T2 owns `app-paths.ts`, `src/shared/claude-settings.ts` and `files.ts`.
  - T5 owns `parse.ts` and `rules.ts`.
- **W2:** T3, T4, T6 and T10, in parallel.
  - T3 needs T2's types. It owns `write.ts`, `check.ts` and the hook files.
  - T4 needs T2's paths. It owns `schema-cache.ts`, `resources/`, `electron-builder.yml` and `release.sh`.
  - T6 needs T5. It owns `scan*.ts` and `insights-db.ts`.
  - T10 needs T5. It owns `insights.ts`, `grouping.ts` and `jsonc.ts`'s new function.
  - T3 and T10 both append types to `src/shared/claude-settings.ts`, in separate blocks, so the integrator typechecks after each merge.
- **W3:** T7 (needs T2, T3 and T4) and T11 (needs T6 and T10), in parallel.
  - T7 owns `service.ts`, `ipc.ts`, the preload and `index.ts`.
  - T11 owns `model.ts`, `classifier.ts`'s export, and the settings type and spec.
- **W4:** T8 (needs T1 and T7).
- **W5:** T9, T12 and T13, in parallel (all need T8).
  - Each has its own new files, and adds one line to `views/claude-settings.ts`.
  - T12 and T13 both edit `service.ts`, in separate methods: T12 the insights methods, T13 the allowed paths and schemas.
  - The reviewer runs A1 at the end of the wave: it must be green.

## Self-review

- **Spec coverage:**
  - 5.1, the file list: T2 and T8.
  - 5.2, opening it: T1 (commands), T8 (gear, sidebar, which file) and T13 (Open Settings (JSON)).
  - 5.3, the editor: T1 (Monaco, theme, `jsonEditorFocus`), T8 (toolbar, problems, unsaved, rule completion) and T9 (changed on disk).
  - 5.4, validation and the schema: T4 (fetch, cache, bundled copy, catalog), T3 (the main-side check) and T8 (Save anyway, Refresh schema).
  - 5.5, saving and backups: T3 (one write path, backups, retention, hook setup) and T9 (Previous versions).
  - 5.6–5.9, insights: T5 (matcher, prompt-worthy), T6 (scan, history), T10 (project and user rules) and T12 (panel, actions, Undo, examples, Remove from N projects).
  - 5.10, the local model: T11.
  - 5.12, the provider shape: T2 and T13.
  - Section 6's tests are spread over the tasks, including the Testcontainers Ollama test (T11), the schema 301 test (T4), the scan worker (T6) and the acceptance test (A1).
  - 5.11 (remote) is out of this plan, as the spec says.
- **Step scan:** every task has a failing test with exact assertions, a run command with the expected failure, the implementation, the gates, and a commit followed by merge and `npm run ship`. A1 and the first test of T1 name the button and copy that make them fail.
- **Type consistency:**
  - `SettingsFileRef`, `WriteResult`, `BackupInfo`, `Risk`, `Suggestion` and `Insights` live once, in `src/shared/claude-settings.ts`.
  - `ToolUseRecord`, `Lists` and `MatchCtx` live once, in `rules.ts`.
  - `Proposal` lives in `grouping.ts`, and `CachedRefinement` in `insights-db.ts`.
  - `writeSettingsFile` has one signature, used by T7, T12 and the hook setup.
  - The six command ids appear once, in `claude.ts`.
- **Review Focus:** each item has its test in its owning task: 1 in T3, T7 and T9; 2 in T3; 3 in T3; 4 in T1 and T8; 5 in T11 and T12.
- **Proportion:**
  - One new dependency, as approved.
  - No ajv, no Monaco plugin, and no second editor library.
  - The insights store is one small SQLite file, not a migration in `inbox.db`.
  - The scan's main-thread fallback and approximate `ruleCovers` are marked with `ponytail:` notes.
  - The largest tasks (T8, T10 and T12) are the ones the spec spends most words on.
