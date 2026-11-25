# Switchboard: Claude settings editor with permission insights — design

Date: 2026-11-21. Approved by the first user 2026-11-21. Decided with the first user in conversation on 2026-11-21. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec") and the commands and config design (`2026-11-21-commands-config-cli-plugins-design.md`, "the commands spec"). The commands spec's 5.4 says "Settings: Open Settings (JSON)" uses this design's built-in JSON editor.

## 1. Why

Claude Code's behaviour is set by JSON files spread over the Mac: one for the user, two per project, one from an organisation, and Claude Desktop keeps its own. MCP servers are set in two more: a project's `.mcp.json` and Claude Desktop's `claude_desktop_config.json`. Editing them by hand is easy to get wrong. A typo breaks the file, a wrong key is silently ignored, and there's no undo once it's saved.

The permission lists are the hardest part. The first user runs almost everything in bypass mode (about 98% of recorded permission modes), so their `permissions.allow` and `permissions.deny` lists say little about what their agents actually do. Moving to auto or default mode means writing rules that cover what ran, without allowing much more than that. Switchboard already reads every transcript, so it can show which rules would have covered what ran, and which rules are stale, duplicated or too wide.

The first user's words:
- "Allow me to edit Claude settings files. (again, may add codex, OpenCode compatability later). Any changes, etc., would create a backup version with a timestamp before over-writing. It should also validate according to the Claude schema (https://json.schemastore.org/claude-code-settings.json) before saving. Ideally, it would do code highlighting and auto-completing (e.g., adding a new element and as I type "attr", it shows "attribution" based on the schema)."
- "For a local project (e.g., .claude/settings.json or .claude/settings.local.json), offer the user insights on their permissions.allow and permissions.deny based on their allowance/denials in the various transcripts of that folder. For the user level (e.g., ~/.claude/settings.json), offer the user insights on their permissions.allow and permissions.deny based on their various project-level permission grants."

## 2. Goals, non-goals, anti-goals

**Goals**
- **One screen lists every Claude settings file** Switchboard can find: the organisation's (view only), the user's, each project's two files and its `.mcp.json`, Claude Desktop's configurations, and Claude Desktop's MCP servers.
- **A real JSON editor** (Monaco) with colouring, schema completion ("attr" offers "attribution"), hover help and live errors. The same editor opens Switchboard's own `settings.json` and `keybindings.json`.
- **Safe saves:** validated against the Claude Code schema, and backed up with a timestamp into Switchboard's data folder before every write. Each file has a "Previous versions" button to view, compare and restore its backups.
- **Permission insights** for project files (from that folder's transcripts) and for the user file (from every project's files): suggested allow and deny rules, and clean-up of existing rules. Each one is applied with one click to the open buffer.
- **The local model** groups commands into rules and explains them, and nothing it says is shown without being checked.

**Non-goals (for now)**
- Remote machines' files. They are a later phase, after the local one ships (5.11).
- Codex and OpenCode settings. They come later through the same provider shape (5.12).
- Writing `_meta.json`: creating, renaming or applying Claude Desktop configurations. That stays in Claude Desktop.
- Editing managed settings. They are view only.
- Other files under `~/.claude/`. The first user: "Under ~/.claude/, it should only be settings.json."
- Editing `~/.claude.json`. It holds the user-level `mcpServers`, but it's a large file of Claude Code's own app state (490 KB here), which Claude Code rewrites often. A later option is a view of just its `mcpServers` key, writing back only that key.
- Insights for MCP files. They are edited and backed up, and nothing more.
- A form-based settings screen for Claude settings. The editor is JSON with completion; the "All settings" screen in the commands spec is for Switchboard's own settings only.

**Anti-goals: failure even if it works**
- A save that corrupts or loses a settings file.
- Writing any file without a backup of what was there.
- **Secrets in MCP configs leaking.** MCP configs hold commands and `env` blocks with secrets, as settings files' `env` does. Their contents are never logged and never sent to any model, local included, unless a later design says otherwise.
- Insights leaking transcript content off the Mac, to a cloud model or anywhere else.
- A suggested rule wider than what was observed, presented as safe.
- Switchboard writing a file the user didn't save. Insights change the buffer, never the file.

## 3. Constraints and facts found

- **Platform:** macOS on Apple silicon, Electron 45, TypeScript. The renderer runs sandboxed with context isolation, and its CSP is `default-src 'self'`, so everything the editor needs is bundled; nothing loads from a CDN.
- **New dependency, approved:** `monaco-editor` (the first user: "Yes add the monaco-editor package"). No other new dependency. In particular no `ajv`: see 5.4 for how saving is checked without it.
- **The schema** (fetched once on 2026-11-21, not committed):
  - `https://json.schemastore.org/claude-code-settings.json` answers **301** to `https://www.schemastore.org/claude-code-settings.json`. The fetch must follow redirects.
  - It is draft-07, `$id` `https://json.schemastore.org/claude-code-settings.json`, 231 KB, with about 150 top-level properties, including `attribution`, `permissions`, `env`, `hooks` and `$schema`.
  - Top-level `additionalProperties` is `true`, so an unknown key is not an error. `permissions` has `additionalProperties: false`.
  - It says `allowTrailingCommas: false`. Claude Code's files are plain JSON, not JSONC: comments and trailing commas are errors in these files (unlike Switchboard's own).
  - `permissions` holds `allow`, `deny` and `ask` (arrays of rules, each `uniqueItems`), `defaultMode` (`acceptEdits`, `bypassPermissions`, `default`, `delegate`, `dontAsk`, `plan`, `auto`, `manual`), `disableBypassPermissionsMode`, `disableAutoMode` and `additionalDirectories`.
  - `allowManagedPermissionRulesOnly` (managed only) makes Claude Code ignore every user and project allow, ask and deny rule.
- **Permission rule syntax** (`$defs.permissionRule`):
  - The pattern is `^((Agent|Artifact|Bash|Cd|Edit|EnterWorktree|ExitPlanMode|Glob|Grep|KillShell|LSP|Monitor|MultiEdit|NotebookEdit|PowerShell|Read|ShareOnboardingGuide|Skill|TaskCreate|TaskGet|TaskList|TaskOutput|TaskStop|TaskUpdate|TodoWrite|ToolSearch|WebFetch|WebSearch|Workflow|Write)(\([^)]+\))?|mcp__.*)$`.
    - It is a closed list of tool names, so a rule for a tool newer than the schema fails it.
    - The specifier can't contain `)`, so `Bash(echo $(date))` fails it too.
  - Forms in its examples:
    - a bare tool: `Bash`, `Edit`, `WebFetch`;
    - an exact command: `Bash(npm run build)`;
    - wildcards anywhere: `Bash(npm run *)`, `Bash(ls*)`, `Bash(git * main)`;
    - the older prefix form `Bash(git add:*)`, which is in the `permissions` example;
    - paths, gitignore-style: `Edit(/src/**/*.ts)`, `Read(./.env)`, `Read(~/Documents/*.pdf)`, and `//` for an absolute path, `Read(//Users/alice/secrets/**)`;
    - `WebFetch(domain:example.com)`, `Agent(Explore)`, `Skill(*)`;
    - MCP: `mcp__puppeteer` (a whole server) and `mcp__github__search_repositories` (one tool).
  - The rule descriptions point to `https://code.claude.com/docs/en/settings#permission-rule-syntax` for the meaning of each path prefix.
- **Files on the first user's Mac** (names and modes only; no settings contents were read):
  - `~/.claude/settings.json` is a regular file, mode 0600. `~/.claude/` also holds `settings.local.json`, `settings.bedrock.json`, `settings.litellm.json` and `settings.og.json`, which are not listed (the first user's rule above).
  - The hook setup's earlier backup, `~/.claude/settings.json.switchboard-backup-20261121T151716`, was mode **0644**. The apply step in `src/main/hooks/settings-edit.ts` writes backups with the default mode, so a 0600 file's secrets became readable by other users. The first user changed it to 0600 on 2026-11-21. In this design every backup is 0600, and the hook setup moves to the shared write function (5.5).
  - **Claude Desktop:** the folder the first user named lives at `~/Library/Application Support/Claude-3p/configLibrary/`. It holds `_meta.json` (`{appliedId, entries: [{id, name}]}`, today a single "Default") and one `<GUID>.json` per configuration (today `{}`). Both are mode 0600, and there is a `.DS_Store`. The regular `~/Library/Application Support/Claude/` has no `configLibrary`, but it does hold `claude_desktop_config.json` (Claude Desktop's MCP servers, mode 0600).
  - `~/.claude.json` is mode 0600 and 490 KB.
  - **Managed settings:** `/Library/Application Support/ClaudeCode/` exists but is empty, so there's no `managed-settings.json` on this Mac.
- **Schemas for the other files.** The schemastore catalog (`https://www.schemastore.org/api/json/catalog.json`, checked 2026-11-21) has no schema for `.mcp.json`, `claude_desktop_config.json` or the Claude Desktop configurations. It has Claude Code schemas for settings (its `fileMatch` is only `**/.claude/settings.json`), keybindings, plugins, marketplaces and `launch.json`. So those three files get JSON syntax checks only, until a schema appears (5.4).
- **Transcripts** (the main spec's section 4): one JSON object per line under `~/.claude/projects/<encoded folder>/`. The `cwd` on each line is the reliable folder, since a worktree session can log under its parent's folder. Claude Code deletes them after `cleanupPeriodDays` (default 30), so history is about 30 days unless the user raised it.
  - Of the first user's recorded permission modes, about 98% are `bypassPermissions`: 5,316, against 32 `auto`, 14 `plan` and 11 `default`.
  - Only 8 transcripts contain a rejected tool use. A rejection is a tool result whose text includes "doesn't want to proceed with this tool use".
  - Transcripts don't say whether a use that ran was allowed by a rule or approved at a prompt.
  - The parser (`src/main/transcript/parse.ts`) keeps tool uses (`name`, `input`, `id`) and tool-result IDs, but not result text or permission modes. It is the one place transcript parsing lives, and it is extended there (5.8).
- **Already in the codebase:**
  - `src/main/config/jsonc.ts` (commands spec, stage 1, task 1): `parseJsonc` with line and column errors, and comment-preserving edits.
  - The Ollama client path in `src/main/asks/classifier.ts` (`makeClient`, `OLLAMA_URL`, lenient JSON parsing), and the setup card in `src/main/models/setup.ts`.
  - The local model spike (`docs/spikes/2026-11-21-local-model.md`). Ollama's Anthropic API ignores `output_config.format`, so a prompt asks for JSON and the reply is parsed leniently. `thinking: {type: "disabled"}` is honoured and turns an 11.8 s qwen3 call into about 1 s. The recommended model is `qwen3` (`RECOMMENDED_MODEL`).
- **Claude Code itself writes `.claude/settings.local.json`** when the user picks "don't ask again" at a prompt, so a file can change while it's open in the editor.
- **Order of work (the builder's call):** this starts after the commands spec's stage 1 is in `main`. It needs the command registry, the palette, `jsonc.ts` and the settings registry's schema.
- **Rules carried over:** Testcontainers for integration tests; no personal names, hosts or paths in code or fixtures (main spec decision 11); no AI attribution in commit messages.

## 4. Approaches considered (the editor)

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **Monaco** (`monaco-editor`) with its JSON language service | VS Code's editor: schema completion, hovers, errors, folding and a diff view for backups, all built in. It's large (several MB) and needs a web worker, but it's loaded only on this screen. |
| B | CodeMirror 6 with `@codemirror/lang-json` and a schema plugin | Smaller and modular, but schema completion and hovers come from third-party packages or code we'd write. It's several new dependencies, not one. |
| C | A plain textarea, plus `ajv` for validation | Smallest, but no highlighting or completion, which the first user asked for ("Ideally, it would do code highlighting and auto-completing"). |

The first user approved A and the `monaco-editor` package.

## 5. Design

### 5.1 The file list

The editor is a screen in the main window. On the left is a list of files with a search box that filters by file name, project name or path. On the right is the editor. The list has five groups:

1. **Organisation.** `/Library/Application Support/ClaudeCode/managed-settings.json`, shown only when it exists, with the label **"Set by your organisation — read only"**. It opens read-only.
2. **User.** `~/.claude/settings.json`. Nothing else under `~/.claude/`.
3. **Projects.** For every folder Switchboard knows a local agent in: `.claude/settings.json`, `.claude/settings.local.json`, and `.mcp.json` at the project root (Claude Code's project MCP servers).
   - Grouped by project folder. Each group is named the way the sidebar names the agent, with the folder path under it.
   - Subtitles: settings.json is "Shared: usually checked in"; settings.local.json is "Only you"; `.mcp.json` is "MCP servers: usually checked in".
   - A missing file shows **Create**, which opens a buffer holding `{}`. The file is written only on Save, which also creates `.claude/` if needed.
4. **Claude Desktop.** The configurations in `_meta.json`, listed by `name`, with the one whose `id` is `appliedId` marked "Applied".
   - Choosing one edits `<id>.json` in the same folder. `_meta.json` is read, never written.
   - An entry whose file is missing shows Create. GUID files not listed in `_meta.json` aren't shown, since Claude Desktop doesn't use them.
   - The group is hidden when the folder doesn't exist.
5. **MCP servers (Claude Desktop).** `~/Library/Application Support/Claude/claude_desktop_config.json`, editable, shown when the file exists. After a save, the same "Restart Claude Desktop for changes to apply" note shows.
- **Which folders count as projects (the builder's call):** the distinct `cwd` of every local agent in the store, including ended and trashed ones. Removing an agent only hides it (main spec 6.11), and its folder's files are still the user's. When several agents share a folder, the group takes the most recently active agent's name.
- The list is rebuilt each time the screen opens and when an agent is added, by checking which files exist. Contents are read only when a file is opened, or by insights (5.6).
- **Switchboard's own files** (`settings.json`, `keybindings.json`) open in the same editor from their commands (commands spec 5.4). They aren't in this list.

### 5.2 Opening it

- **From the palette** (commands in a new "Claude" category):
  - **"Claude: Edit User Settings"** (`claude.editUserSettings`).
  - **"Claude: Edit Project Settings"** (`claude.editProjectSettings`) for the open agent's folder. Its `when` is `agentOpen && !agentRemote` until the remote phase.
  - **"Claude: Open Settings Files"** (`claude.openSettingsFiles`) opens the list with nothing selected. (The builder's call: it's the entry point for the managed, Claude Desktop and MCP files.)
- **From a gear button in the agent header**, next to the mute bell and the trash button. It runs `claude.editProjectSettings` for that agent. It is hidden for remote agents until the remote phase.
- **Which project file opens (the builder's call):** `settings.local.json` if it exists, then `settings.json`. If neither exists, the project's group is selected, showing both Create buttons.
- **"Settings: Open Settings (JSON)" and "Keybindings: Open Keybindings (JSON)"** switch from `open -t` to this editor when it ships (commands spec 5.4).
- A sidebar entry, "Claude settings", sits with "Notification settings" and "Ask detection". (The builder's call.)

### 5.3 The editor

- **Monaco**, with only the JSON language loaded. Its worker is bundled through Vite, and `enableSchemaRequest` is off. Schemas come from the main process (5.4), never fetched by the renderer.
- **The theme** follows the macOS light or dark setting live, using the app's monospace font and colours.
- **Per file kind:**

  | File | Schema | Comments and trailing commas | Editable |
  |---|---|---|---|
  | Managed, user, project, local | Claude Code settings | errors | managed: no; others: yes |
  | Claude Desktop `<GUID>.json` | none unless one is found (5.4) | errors | yes |
  | Project `.mcp.json`, Claude Desktop `claude_desktop_config.json` | none unless one is found (5.4) | errors | yes |
  | Switchboard `settings.json`, `keybindings.json` | Switchboard's own (commands spec 5.4) | allowed (JSONC) | yes |

- **Completion and help** come from the schema: property names ("attr" offers "attribution"), enum values (`defaultMode`), and descriptions on hover. Inside `permissions.allow`, `deny` and `ask`, a small completion provider also offers the tool names from the rule pattern, then `(`. (The builder's call.)
- **A toolbar** shows the file's path, its group, and the buttons **Save** (⌘S), **Revert** and **Previous versions** (5.5). Under it is a problem count. Clicking it lists the problems, and clicking one jumps to its line.
- **Unsaved changes:** switching files or closing the screen with a changed buffer asks "Save changes to <name>?" with Save, Don't save and Cancel. Save follows the same rules there as in 5.4.
- **The file changes on disk while it's open** (Claude Code writes `settings.local.json` itself). The file is watched:
  - an unchanged buffer reloads quietly;
  - a changed buffer shows "<name> changed on disk" with **Reload**, **Compare** (Monaco's diff view) and **Keep mine**. "Keep mine" saves over it through the normal flow, which backs up the version on disk first.
- **Nothing logs file contents.** Settings files can hold secrets in `env`, and MCP configs hold commands and `env` too. No file's text is written to Switchboard's logs. No MCP config, and nothing from a settings file but its `permissions`, is sent to any model, local included (5.10).
- A new context key, `jsonEditorFocus`, scopes ⌘S and the editor's own shortcuts. (The builder's call.)

### 5.4 Validation and the schema

- **The Claude Code schema** is fetched in the main process from `https://json.schemastore.org/claude-code-settings.json`, following redirects.
  - It's cached at `<data>/schemas/claude-code-settings.json` with its ETag, and refreshed at most once a day, when the editor opens.
  - **A bundled copy** ships in the app's resources for offline use and first launch. A small script refreshes it before each release. The cached copy is used when it's newer than the bundled one.
  - A failed fetch keeps whatever copy it has, with no notice beyond a "Schema from <date>" line in the problems list.
- **Syntax errors block saving.** While the text doesn't parse (or, in a Claude file, has a comment or a trailing comma), Save is disabled.
- **Schema errors warn, and "Save anyway" saves** (the first user, 2026-11-21). Schema errors are Monaco's markers for wrong types, bad enum values, unknown keys under `permissions`, rules that don't match the rule pattern, and duplicates in a `uniqueItems` list.
  - With only schema errors left, Save becomes **"Save anyway…"**. It opens a warning listing each error with its line: "Claude Code's schema reports N problems. Claude Code may ignore or reject these settings." The buttons are **Save anyway** and **Cancel**.
  - Saving anyway is a normal save: the backup is made first, as always.
  - The schema lags Claude Code, so a valid rule can fail it: a rule for a tool newer than the schema, or a `)` inside a rule (section 3). The warning also has **"Refresh schema"**, which fetches it again at once and re-checks.
  - After a refresh the warning says "Fetched the schema again just now." or "Couldn't fetch the schema just now; this is the copy from <date>.", then "It still reports N problems." When the JSON check doesn't answer after the refresh, it keeps the list and says "The JSON check didn't answer, so this list is from before the refresh." instead.
  - When the JSON check doesn't answer at Save, nothing is written: "The JSON check didn't answer, so nothing was saved. Try again."
  - Warnings, such as deprecated keys, never need "Save anyway".
- **The other files:** at each schema refresh, the main process checks the schemastore catalog (`https://www.schemastore.org/api/json/catalog.json`) for an entry whose `fileMatch` covers a Claude Desktop configuration, `.mcp.json` or `claude_desktop_config.json`. If one is found, it's cached and used like the settings schema. None exists today (section 3), so these files get JSON syntax checks only.
- **The main process checks again before writing.** It doesn't trust the renderer's markers alone, and it needs no `ajv`:
  - The text must parse. Claude files use strict `JSON.parse`; Switchboard files use `parseJsonc`.
  - The top level must be an object, or an array for `keybindings.json`.
  - For Claude settings files, every rule in `permissions.allow`, `deny` and `ask` must match the schema's rule pattern, which is read from the cached schema. A rule that fails is refused unless the request says the user chose "Save anyway".
  - Anything else the schema says is checked in the renderer, through "Save anyway".

### 5.5 Saving, backups and previous versions

**Every write goes through one function in the main process**, `writeSettingsFile(ref, text, baseHash, { saveAnyway })`. Save, restore, Create, the "Remove from N projects" action in 5.9, and the hook setup (main spec 6.9) all use it.

1. **Refuse** read-only files, such as managed settings.
2. **Check the text** (5.4). If it fails, nothing is written, and the reason is returned. Rule-pattern failures pass only with `saveAnyway`.
3. **Resolve symlinks** and work on the real file. A dotfiles symlink stays a symlink.
4. **Check for a conflict.** If the file's current hash isn't `baseHash` (the hash when the buffer was loaded), return "changed on disk" (5.3).
5. **Back up**, if the file exists, into Switchboard's data folder (below). The backup is mode 0600, whatever the original's mode.
   - The copy refuses to overwrite an existing file, then is read back and compared.
   - **If the backup fails for any reason, nothing is written.**
6. **Write atomically.** The text goes to a temporary file in the same folder with the original's mode, then is synced and renamed over the original. New files get 0600, except a project's `.claude/settings.json` and `.mcp.json`, which get 0644 because they're normally checked in. (The builder's call.)
7. **Read back** and parse, and return the new hash. The buffer's `baseHash` becomes it.
8. **Prune** that file's old backups (below).

- **The text is written exactly as typed.** Nothing reformats it or adds `$schema`.
- **Claude Desktop:** after saving a configuration or `claude_desktop_config.json`, a note says **"Restart Claude Desktop for changes to apply"**.

**Where backups go** (the first user: "Switchboard's data folder AND provide a button to see/diff/restore previous versions"):
- `~/Library/Application Support/Switchboard/backups/<kind>/<stable-id>/<name>.<timestamp>.bak`. They're never inside a project or repo, so they can't be committed by accident.
  - **`<kind>`** is one of `claude-user`, `claude-project`, `claude-local`, `project-mcp`, `claude-desktop`, `desktop-mcp` or `switchboard`.
  - **`<stable-id>`** is the first 16 hex characters of the SHA-256 of the file's real path, after symlinks are resolved. The same file always maps to the same folder.
  - **`<timestamp>`** is `new Date().toISOString()` with `:` replaced by `-`. For example: `.../claude-local/3f9a0c1d2e4b5a67/settings.local.json.2026-11-21T14-03-07.123Z.bak`.
  - Folders are mode 0700 and files 0600.
  - Each `<stable-id>` folder also holds `path.txt`, the original path, so a person browsing the folder in Finder can tell which file the backups belong to. (The builder's call.)
- **User-level and Claude Desktop backups go there too (the builder's call),** not only project ones. There's one place to look and one rule. A 0600 file never gets a looser copy beside it, and Claude Desktop's folder gets no stray files.
- **The hook setup moves to this function** (main spec 6.9), so its backups go there too.
  - Existing `<name>.switchboard-backup-*` files next to `~/.claude/settings.json` are left where they are.
  - They're shown in the file's Previous versions, marked "older backup, next to the file", and are never pruned.
- **Retention (the builder's call):** after each successful backup, keep that file's last **50** backups, plus every backup from the last **30 days**. Older ones in that file's folder are deleted.
  - Only `*.bak` files that Switchboard wrote in its own data folder are deleted. Never the one just made, never a file next to the original.

**Previous versions** (a button on every editable file):
- It lists the file's backups newest first, with date and size. Its footer names that file's backup folder in the data folder, even before the first backup. If the list can't be read, it says "Couldn't list the backups." (never the empty line).
- **View** opens a backup read-only.
- **Compare** opens Monaco's diff view: the backup against the current file. Its bar counts the lines, "N lines only in the backup, M lines only in the current file.", or says "No differences: the backup is the same as the current file." when they match.
- **Restore** loads the backup's text into the buffer, marked "Restored from <date>. Save to apply." Saving it is a normal save, so the current file is backed up first and the text is checked.
  - A backup that's the same as the editor's text changes nothing, and says "This backup is the same as the editor's text."

### 5.6 Insights: shared parts

- **A panel beside the editor**, shown for user, project and local files. It isn't shown for managed settings, Claude Desktop's files, `.mcp.json`, or Switchboard's own files.
- **Every suggestion has one action**: **Add to allow**, **Add to deny**, **Remove**, or **Replace with …** (a remove and an add as one undoable edit, for narrowing a rule).
  - Actions edit the **open buffer** through Monaco, as one undoable edit each. The edit is computed with `jsonc.ts`'s comment-preserving edits, so the rest of the file is untouched.
  - **Nothing is written until the normal Save.**
  - An applied suggestion is shown as applied, with Undo.
  - While the buffer doesn't parse, the actions are disabled, with "Fix the JSON errors to apply suggestions".
  - Suggestions are recomputed against the buffer after each edit and each save, so an applied rule leaves the list and a saved promotion reappears as "Covered" (5.9).
- **Each suggestion shows its evidence:** the rule, the uses it covers, and a count (for example "Bash(npm test:*) — 41 uses in 6 sessions"). Expanding it lists up to 10 matching commands or paths, read live from the transcripts, never from a cache.
- **A rule is never called "safe".** Each shows a **low, medium or high** risk and a one-line "what this lets Claude do".
  - A wildcard rule that also matches things that never ran says so: "Also allows commands that never ran here." The word is "commands" for Bash, "files" for path rules, "domains" for `WebFetch`, "tools" for `mcp__` rules, and "uses" for anything else (the first user approved "domains" and "tools").
- **The rule matcher.** One matcher, in the main process, decides whether a rule covers a use. It's used for counting, coverage, conflicts, clean-up and checking the model's output.
  - **Bash:** an exact command, the `:*` prefix form, and `*` wildcards anywhere. A compound command (`&&`, `||`, `;`, `|`) is covered only when every part is.
  - **Paths:** the gitignore-style rules and the `//`, `~/`, `/` and `./` prefixes, as the Claude Code docs define them. The builder confirms each prefix against the docs link in the schema before writing the matcher, using `path.matchesGlob` (Node's own).
  - **`WebFetch(domain:…)`**, `mcp__server` and `mcp__server__tool`, `Agent(...)` and `Skill(...)`.
- **The form of new rules (the builder's call):** the form the file already uses most, either `:*` or ` *`. In a file with neither, it's the `:*` form, as in the approved examples.
- **Evaluation follows Claude Code's own order:** deny, then ask, then allow, merged across managed, local, project and user files. When managed settings set `allowManagedPermissionRulesOnly`, the panel shows one banner instead of suggestions: "Your organisation's rules are the only ones Claude uses here."

### 5.7 Insights: what counts as a use

- **Uses** come from the transcripts whose lines have a `cwd` equal to the project folder or inside it. That includes worktrees, wherever their transcripts are filed.
- **Each tool use gets:**
  - its tool and input;
  - the permission mode in force, which is the `permissionMode` of the latest user line before it in that session;
  - an **outcome**:
    - **rejected:** its result includes "doesn't want to proceed with this tool use";
    - **ran:** any other result, errors included;
    - **unknown:** no result.
- **Prompt-worthy uses.** Only uses Claude Code would prompt for in default mode count. Read-only tools on paths inside the project (`Read`, `Glob`, `Grep`, `LS`), `TodoWrite` and the task tools are left out. The builder confirms the list against the permissions docs. Reads outside the project count.
- **"Approved" uses** are prompt-worthy uses that **ran**, in any mode. Transcripts can't tell a prompt approval from a matching rule. So a use counts toward a suggestion only when no rule in effect already covers it, and that is what "prompts saved" means: **prompt-worthy uses that ran and that no existing rule covers**.
- **Coverage:** "these N rules cover X% of what ran here". X is the share of prompt-worthy uses that ran and would be covered by the existing rules plus the N suggestions.
- **History:**
  - Transcripts go back about `cleanupPeriodDays` (30 days by default).
  - To judge "unused in 90 days", Switchboard keeps a small table of `(settings file, rule, last matched at)`, updated at each scan. It holds rules and dates, never commands or transcript text.
  - Until 90 days of history exist, a stale rule says "No use in the last N days (history starts <date>)".
- **Scanning** runs in a worker thread, so the main process stays responsive. It streams each transcript line by line, and reads a tool result's text only as far as the rejection check needs.

### 5.8 Project insights (`.claude/settings.json`, `.claude/settings.local.json`)

- **Suggested allow rules.** Approved uses not covered by an existing rule are grouped into rules, such as `Bash(npm test:*)`, `Edit(src/**)` and `WebFetch(domain:…)`, each with its use count. They're ranked by prompts saved. The list starts with the framing: **"These N rules cover X% of what ran here."** (for one rule, "This 1 rule covers X% of what ran here.")
- **Suggested deny rules** come from rejected uses, grouped the same way but kept narrow.
  - A deny suggestion says how many approved uses it would also have blocked.
  - It's offered only if that number is 0. Otherwise a narrower rule is offered: the exact command.
- **Clean-up** of the open file's existing rules:
  - **unused:** rules that matched nothing in 90 days (5.7) → Remove;
  - **duplicates:** the same rule twice in one list, or one rule covered by another in the same list → Remove;
  - **contradictions:** an allow overlapping a deny or an ask. Deny wins, so the allow is dead where they overlap → Remove, or keep it, with the reason shown;
  - **allows wider than anything that ran:** a wildcard whose matches all share a longer prefix, for example `Bash(git:*)` when only `git status` and `git diff` ran → Replace with the narrower rules;
  - **already covered by user settings:** a project allow that a user allow already covers → Remove. In `settings.local.json`, a rule the project's `settings.json` already covers counts too.
- **Managed settings:** a suggestion that a managed deny would block is dropped. A rule in the file that managed settings override is flagged.
- **The parser change:** `parseLine` also records, for each tool result, whether it was a rejection, and records the line's `permissionMode`. It still drops the result text. Fixtures are scrubbed copies of real lines, including a rejection.

### 5.9 User insights (`~/.claude/settings.json`)

- **The input** is the `permissions` lists of every project's two files (5.1). Only `permissions` is read from them; `env` and everything else are never looked at.
- **Promote:** a rule found in **3 or more projects** is suggested as Add to allow (or deny) for the user file, with the projects named.
  - Two rules count as the same when they're the same string, or the same apart from `:*` against ` *`.
  - After the user file is saved with the promoted rule, the suggestion becomes **"Remove from N projects"**. It shows each file and the line that would go, and on confirm writes each one through `writeSettingsFile`, with its own backup. (The builder's call: the open buffer is still only saved by Save, and other files change only after a confirm that lists them.)
    - The results are titled "Removed <rule> from N files", with one row per file: "<project> · <name>: removed. The version that was there was backed up first:" and the backup's path, or "<project> · <name>: not written. <reason>.", for example "<name> has none of those lines now" or "<name> changed on disk".
- **Conflicts:** a rule allowed in one place and denied in another, user against project, or within the user file. It says which wins (deny), and where.
- **Covered:** project rules that a user rule already covers, with the same "Remove from N projects" action.
- **Managed settings:** a suggestion a managed deny would block is dropped. User rules that managed settings override are flagged.
- User insights don't read transcripts. They're deterministic, so the model only writes the risk lines and the summary.

### 5.10 The local model

- **What it does:**
  - **Groups concrete uses into rules.** It's given the uncovered approved uses (tool, the command or the path relative to the project, the domain) with counts, and returns rule proposals with the uses each covers. It also knows when a group is too wide: `Bash(npm:*)` for `npm test` and `npm run lint` is too wide, and `Bash(npm test:*)` plus `Bash(npm run lint:*)` is better.
  - **Writes a line per rule:** "what this lets Claude do", with a **low, medium or high** risk.
  - **Writes a short summary** of the panel, of 2 or 3 sentences.
- **Guard rails:**
  - **LOCAL ONLY, always,** even if ask detection uses Bedrock, a gateway or the Anthropic API. The insights client is always the Ollama client at `OLLAMA_URL`. There's no setting that points it anywhere else.
  - **Its output is checked before it's shown:**
    - each rule must match the schema's rule pattern;
    - each must actually match every use it claims, by the matcher in 5.6. Claims that don't match are dropped, and a rule left with none is dropped;
    - an allow rule must match **nothing that was rejected** in this project, and nothing a managed deny blocks;
    - some rules are never suggested as allows: a bare `Bash`, `Edit`, `Write` or `WebFetch`; `Bash(*)`; `Edit(**)` and the like; and a whole MCP server with tools that never ran. (The builder's call.)
    - **Risk floor (the builder's call):** the model can raise a risk but never lower it below a fixed floor. Rules for shells and interpreters (`bash`, `sh`, `zsh`, `python`, `node`, `npx`, `eval`, `env`, `xargs`, `sudo`), for network tools (`curl`, `wget`, `ssh`, `scp`), for `rm`, and any write outside the project are **high**. Any other wildcard is at least **medium**.
    - The model's text is shown as plain text, escaped, and cut to 140 characters.
  - Uses the model left out, or whose rules failed, fall back to prefix grouping.
- **Without a local model** (Ollama missing, not running, or no model), insights use **plain prefix grouping**:
  - Bash: the first word, plus the second if it's a subcommand and not a flag or path (`git status`, `npm test`), as `:*`;
  - paths: the deepest common folder;
  - WebFetch: per domain.
  - Risk then comes from the floor alone. The panel shows "Grouped without a local model", with a link to the local-model setup card (main spec 6.4.1).
- **Which model (the builder's call):** a new Switchboard setting, `claude.insights.model`. When it's empty, it uses the ask-detection model if that's a local one, else `RECOMMENDED_MODEL` (`qwen3`) if Ollama has it, else the fallback.
  - Calls disable thinking, ask for JSON in the prompt, and parse leniently, as the classifier does. Each call has a 60 s timeout.
  - At most 300 distinct uses go in one call, the most frequent first. The rest are prefix-grouped.
- **Background and cache:**
  - Opening a file shows the deterministic results at once. The model's grouping replaces them when it's ready, with "Refining with qwen3…" while it works.
  - The model's results are cached per project in the store. The key is the model, plus the list of transcript files with their sizes and modification times.
  - New transcripts, or more lines in one, make the cache stale. The panel then refreshes in the background. Counts, coverage and clean-up are recomputed on every open, because they're cheap.
  - The cache holds rules, risk levels and the model's text, **never commands or transcript text**.

### 5.11 Remote machines (a later phase)

After the local version ships, over each machine's existing SSH connection (main spec 6.8), with nothing installed on the remote:

- **Files:** the remote user's `~/.claude/settings.json`, and the two settings files and `.mcp.json` for every folder a remote agent runs in. Managed settings come from Linux's managed-settings path, view only; the builder of that phase confirms the path in the Claude Code docs. Claude Desktop doesn't apply.
- **Read and write through ssh.**
  - The same `writeSettingsFile` steps, run as shell commands through the machine's runner.
  - The backup is made **on the remote**, with `cp` into `~/.switchboard/backups/<kind>/<stable-id>/<name>.<timestamp>.bak` there. That folder is mode 0700 and the file 0600, and it's never inside a project. Retention and Previous versions work as in 5.5, through the runner. (The builder's call for that phase: the backup stays on the machine that owns the file.)
  - Then the new text is written to a temporary file there (`cat >`), and moved over the original with `mv`.
  - The hash check before writing uses `shasum` or `sha256sum`, whichever the remote has.
- **Insights from remote transcripts:** the remote's `~/.claude/projects/` is read over the connection, and only lines with tool uses or tool results are pulled, so whole transcripts don't cross. The model still runs on the Mac. Nothing goes beyond the user's machines and the SSH connection.
- The gear and "Claude: Edit Project Settings" then work for remote agents, and remote files are grouped under their machine's label.
- It gets its own plan when the local phase is done.

### 5.12 Codex and OpenCode (later)

Every kind of file comes from a **`SettingsProvider`**:

```ts
interface SettingsProvider {
  id: string;                       // 'claude-code', 'claude-desktop', 'switchboard'; later 'codex', 'opencode'
  label: string;                    // the group's heading in the list
  list(machine: MachineId): Promise<SettingsFileRef[]>;
  schemaFor(ref: SettingsFileRef): Promise<object | null>;
  insights?(ref: SettingsFileRef): Promise<Insights>;
}
interface SettingsFileRef {
  provider: string; machine: MachineId; path: string; scope: string;
  label: string; readOnly: boolean; format: 'json' | 'jsonc'; exists: boolean;
}
```

- Version 1 has three providers: Claude Code (managed, user, project, local and the project `.mcp.json`), Claude Desktop (its configurations and `claude_desktop_config.json`), and Switchboard's own files. Reading and writing are shared: `writeSettingsFile` and the backup rules apply to every provider.
- Codex (`~/.codex/config.toml`) is TOML, so it will need a TOML mode and a writer. That decision belongs to its own design, as does OpenCode's.

## 6. Testing

- **Unit tests:**
  - backup paths (kind, stable ID, timestamp), 0700 folders and 0600 files, and `path.txt`;
  - retention: 50 kept, plus everything from 30 days, never the newest, never a file outside the data folder, never an older `switchboard-backup-*`;
  - `writeSettingsFile`, on a real temp folder:
    - a backup failure writes nothing;
    - a conflict is refused;
    - a symlink stays a symlink and its target is written;
    - a read-only file is refused;
    - invalid JSON is refused, even with `saveAnyway`;
    - a bad rule is refused without `saveAnyway` and written with it, after the backup;
    - the rename is atomic (a crash between the temp write and the rename leaves the original intact);
  - building the file list: project grouping and naming, missing files, Desktop `_meta.json` (applied, missing file, unknown GUID), managed present and absent;
  - the rule matcher: exact, `:*`, ` *`, wildcards in the middle, compound commands, each path prefix, domains, MCP;
  - the parser: rejections and `permissionMode`, against scrubbed fixtures;
  - prompt-worthy uses, prompts saved and coverage;
  - each clean-up check;
  - promote, conflicts and covered rules for the user file, and the managed-settings cases, including `allowManagedPermissionRulesOnly`;
  - the model-output checks: bad syntax, claims that don't match, matching a rejected use, never-suggested rules, the risk floor;
  - prefix grouping;
  - the MCP files are listed (project `.mcp.json` with Create, `claude_desktop_config.json` when present), and their contents never reach the insights input or the model client.
- **Integration tests:**
  - **Ollama in Testcontainers** (`ollama/ollama`, with a small model pulled in the container): the insights prompt, the lenient parse, the checks and the fallback when the container is stopped. This needs no mock; the model is real, if small.
  - The scan worker over a temp `projects` folder of fixture transcripts.
  - The schema fetch, against a local HTTP server that answers 301 then 200, with an ETag, and against a failure, which falls back to the bundled copy.
  - The remote phase reuses the main spec's SSH container for read, write, backup and conflict.
- **End-to-end tests (Playwright):**
  - opening from the palette and from the gear;
  - typing `"attr` in a user file offers `attribution`;
  - a syntax error disables Save;
  - a schema error turns Save into "Save anyway…", whose warning lists the error, and saving writes the file and a backup;
  - Save makes a 0600 `.bak` under the data folder's `backups/`, and none next to the file;
  - Previous versions: View, Compare against current, and Restore, which loads the backup, then Save;
  - Create on a missing project file;
  - managed settings are read-only with the label;
  - a Desktop configuration save and a `claude_desktop_config.json` save both show the restart note;
  - Create on a missing `.mcp.json`;
  - an insight's Add to allow changes the buffer but not the file until Save;
  - "changed on disk" with Reload, Compare and Keep mine;
  - the fallback card without a model.
- **Acceptance test:** keep the existing ones green. Add one: from the gear on a fixture agent, accept a suggested allow rule, save, and check that the file has the rule and a backup exists.
- **Fixtures** use made-up names and paths (main spec decision 11). No real settings file is copied into fixtures, since they can hold secrets.

## 7. Decided by the first user (2026-11-21)

1. **Edit Claude settings files**, with Codex and OpenCode possibly later. "Any changes, etc., would create a backup version with a timestamp before over-writing. It should also validate according to the Claude schema (https://json.schemastore.org/claude-code-settings.json) before saving." Highlighting and completion: "as I type "attr", it shows "attribution" based on the schema" (5.3–5.5).
2. **Which files:** "Under ~/.claude/, it should only be settings.json. But it should also show any local/project settings.json files (e.g., .claude/settings.local.json and .claude/settings.json)" (5.1).
3. **Insights:** project files from that folder's transcripts; the user file from the project-level grants (5.8, 5.9).
4. **The model:** "For the insights, use the local model (e.g., qwen if needed too)" (5.10).
5. **Claude Desktop and managed settings:** "Other editable file is the Claude Desktop GUID file … Other viewable file is the Claude managed-settings.json file (if it is installed)". The folder turned out to be `~/Library/Application Support/Claude-3p/configLibrary/` (3, 5.1).
6. **Order and dependency:** "Claude settings: local then plan for remote to be done after local is done; Yes add the monaco-editor package" (4, 5.11).
7. **Accepted proposals** (shown to the first user, no objection):
   - the file list: its first four groups (item 10 adds the fifth), the managed label, Create, search, and Desktop by name with the applied one marked, `_meta.json` read-only, syntax-only validation without a schema, and the restart note (5.1);
   - saving: the cached schema with a bundled copy, a timestamped backup before every write, and View and Restore of backups, where Restore backs up first (5.4, 5.5). Where backups go and when errors block were then changed by the first user (items 8 and 9);
   - opening: the two palette commands and the header gear (5.2);
   - project insights: allow suggestions with counts ranked by prompts saved under the "N rules cover X%" framing; deny suggestions from rejections; the clean-up checks; and actions that edit the buffer only (5.8);
   - user insights: promote at 3 or more projects with removal of the project copies, conflicts, covered rules, and the managed-settings handling (5.9);
   - the local model's three jobs and its guard rails: local only, checked output, the prefix-grouping fallback with the setup-card link, and background work with a per-project cache (5.10);
   - Monaco, shared with Switchboard's own JSON files (4, 5.3);
   - remote as a later phase (5.11), and Codex and OpenCode through a named provider interface (5.12).
8. **Save anyway** (the first user's answer, 2026-11-21). JSON syntax errors still block saving. When only schema errors remain, "Save anyway" saves after a warning that lists them, with the backup made first as always (5.4).
9. **Backups in Switchboard's data folder** (the first user's answer, 2026-11-21): "Switchboard's data folder AND provide a button to see/diff/restore previous versions". Project backups never go inside the repo. Every file has Previous versions, with view, compare against current, and restore into the buffer (5.5).
10. **MCP files** (the first user's answer, 2026-11-21): "Yes, editable, also make .mcp.json". `claude_desktop_config.json` is listed as "MCP servers (Claude Desktop)", and each project's `.mcp.json` is listed with Create. Each gets JSON checks, a schema only if one exists, and the backup (5.1, 5.4).
11. **Backup modes** (the first user, 2026-11-21). The first user tightened the hook setup's 0644 backup to 0600. Every backup is 0600, and the hook setup moves to `writeSettingsFile` (3, 5.5).

## 8. The builder's calls (for the first user to review)

Most consequential first.

1. **All backups in the data folder,** user-level and Claude Desktop ones too, not only project ones. One place, one rule, and no looser copy beside a 0600 file (5.5).
2. **Retention:** per file, the last 50 backups plus everything from the last 30 days. Only Switchboard's own backups in the data folder are pruned, and older backups next to files are left alone (5.5).
3. **One write path** (`writeSettingsFile`) for everything, including the hook setup. It resolves symlinks, checks for conflicts, backs up with mode 0600, aborts if the backup fails, and renames atomically (5.5).
4. **The main process checks again before writing** (syntax, top-level shape, and the rule pattern unless "Save anyway" was chosen), without adding `ajv`. The rest of the schema is checked in the renderer (5.4).
5. **Not editing `~/.claude.json`** in this version, though it holds the user's `mcpServers`. A view of only that key is a later option (2).
6. **The risk floor and the never-suggested rules,** which the model can't override (5.10).
7. **"Prompts saved"** counts prompt-worthy uses that ran and that no existing rule covers, because transcripts can't tell a prompt approval from a rule (5.7).
8. **Deny suggestions** are offered only when they'd have blocked no approved use (5.8).
9. **"Remove from N projects"** is a separate, listed confirm after the user file is saved. It writes each project file with its own backup (5.9).
10. **"Unused in 90 days"** is backed by a small table of rules and last-matched dates, because transcripts only go back about 30 days. Until there's 90 days of history, the label says how many days there are (5.7).
11. **The insights model:** the setting `claude.insights.model`, then the local ask-detection model, then `qwen3`. Calls have a 60 s timeout and at most 300 uses each. The cache holds no commands (5.10).
12. **Which folders are projects:** every local agent's `cwd`, including ended and trashed agents. A folder's group takes the most recent agent's name (5.1).
13. **Strict JSON for Claude files** (comments and trailing commas are errors), and JSONC for Switchboard's own (5.3).
14. **New-file modes:** 0600, except a project's `.claude/settings.json` and `.mcp.json` at 0644 (5.5).
15. **The new-rule form** follows the file's existing style, else `:*` (5.6).
16. **Opening:** `settings.local.json` first, then `settings.json`, from the gear and the palette; also "Claude: Open Settings Files" and a sidebar entry (5.2).
17. **Order:** this starts after the commands spec's stage 1 is in `main` (3).
18. **Remote backups** (later phase) stay on the remote, under `~/.switchboard/backups/` there (5.11).
19. **`path.txt`** in each backup folder names the original file (5.5).

## 9. Left to the builder

- The screen's layout and styling, following the app's existing look; the IPC shape; and the store tables (the insights cache and the last-matched dates).
- How Monaco is bundled (the worker setup and any CSP addition such as `worker-src`), and the theme's colours.
- The exact list of tools that don't prompt by default (5.7) and the path-prefix meanings (5.6), confirmed against the Claude Code docs.
- The model's prompt, and the cut-off for "too wide" in prefix grouping.
- The schema refresh script, and where the bundled copy lives in resources.
- Exact wording, beyond what's quoted here.
