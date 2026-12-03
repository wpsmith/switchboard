# Setup and onboarding screen: spec (2026-12-01)

Design and rationale: [../designs/2026-12-01-setup-checklist.md](../designs/2026-12-01-setup-checklist.md). This spec
is what to build. Section numbers are referenced from the plan and from code comments (`setup spec 3.2`).

## 1. Scope

A Setup screen (Settings, first; and the first-run window) with nine rows plus a conditional Command folder row.
Each row detects, shows a version, and offers at most one action. Downloads are verified before anything is put in
place. Updates are tracked for every row and applied only on a click, and only to copies Setup installed. Local
Mac only. No Homebrew, no sudo, no Claude Code installer.

## 2. Shared types (`src/shared/types.ts`)

```ts
export type SetupId = 'path' | 'claude' | 'hook' | 'tmux' | 'herdr' | 'gh' | 'ghAuth' | 'ollama' | 'model' | 'cli';

export interface SetupRow {
  id: SetupId;
  /** checking: first check not back yet; missing: Install; busy: installing or updating; failed: `error`;
   *  you: waiting on the user outside the app (`note` says what); blocked: needs another row first (`note`);
   *  update: a newer version (`latest`); done. */
  state: 'checking' | 'missing' | 'busy' | 'failed' | 'you' | 'blocked' | 'update' | 'done';
  version?: string;
  latest?: string;
  /** Where the copy on PATH is. */
  path?: string;
  /** Setup installed this copy, so Install/Update may replace it. */
  managed?: boolean;
  /** One line under the name: the plan, why it's blocked, how to update a copy that isn't managed, what to do. */
  note?: string;
  /** The Details disclosure: label -> value (URLs, checksums, destination). */
  details?: [string, string][];
  /** What the button does; absent: no button. */
  action?: 'install' | 'update' | 'repair' | 'open' | 'recheck' | 'login' | 'terminal';
  /** busy: bytes done of total (total 0: unknown), and the step. */
  progress?: { done: number; total: number; step: 'download' | 'verify' | 'install' };
  error?: string;
  /** ghAuth while signing in: the one-time code gh printed. */
  code?: string;
}

export interface SetupState {
  rows: SetupRow[];
  /** Rows in state 'update' whose action isn't absent (what the gear dot counts). */
  updates: number;
  /** When latest versions were last looked up (ms), or null. */
  checkedAt: number | null;
}
```

`Snapshot.setup?: SetupState` (absent until the first check finishes). Settings gain
`setup: { checkUpdates: boolean }` (default `true`; in `config/schema.ts` as `setup.checkUpdates`, group "Setup",
"Look for newer versions of tmux, herdr, gh, Ollama, its model and Claude Code. Nothing updates on its own.").
App state `setupOffered?: boolean` is kept by the database like `hooksOffered` (`store/repo.ts`).

## 3. Main process: `src/main/setup/`

### 3.1 `pins.json` and `pins.ts`

```json
{ "tmux": { "version": "3.8", "url": "https://github.com/tmux/tmux-builds/releases/download/v3.8/tmux-3.8-macos-arm64.tar.gz",
            "sha256": "ec926bbf28ddf55d0dc7c9791d43e03e251ddab392d763f7fbb38d4b8408d051", "size": 725788, "minMacos": 15 } }
```

Ships inside the app. `pins.ts` loads and validates it (https URL on an allowed host, 64-hex sha256).

### 3.2 Versions and detection (`detect.ts`)

- `parseVersion(tool, stdout)`: `claude` `^(\d+\.\d+\.\d+)`; `tmux` `^tmux (\S+)`; `herdr` `^herdr (\S+)`; `gh`
  `^gh version (\S+)`. Returns null on anything else.
- `newer(a, b)`: true when b is a newer version than a. Numeric dotted compare; a trailing letter (tmux `3.5a`)
  sorts after the bare number (`3.5` < `3.5a` < `3.6`); `next-…`/other suffixes are not newer.
- `detect(runner, tool)`: `command -v <tool>` through the login shell is not needed: main's PATH is already the
  login PATH, so it resolves `tool` by walking `process.env.PATH` (first executable file), then runs
  `<tool> <versionArg>` with a 5 s timeout. → `{ path, version } | null`.
- herdr below `0.9.1` is reported as installed with `note: 'Switchboard needs herdr 0.9.1 or newer.'` and action
  update (managed) or the how-to note (not managed).
- ghAuth: `gh auth status --hostname github.com` exit 0, then `gh api repos/<slug> --silent` exit 0 → done;
  first fails → missing (action login); second fails → you, note "Signed in, but this account can't see the
  Switchboard repo. Ask the owner to add you." `<slug>` is the updater's repo slug; without one (dev), only the
  first check runs.
- Claude Code missing → state missing, action `recheck`, note "Not found on this Mac. Install it from Anthropic,
  then Re-check.", `details: [['Install page', 'https://code.claude.com/docs/en/setup']]`. No install action.

### 3.3 Managed copies (`managed.ts`)

`<dataDir>/setup/managed.json`: `{ [tool]: { path, version, sha256, at } }`, written atomically after each install.
`isManaged(tool, path)`: an entry exists for `tool`, its `path` equals `path`, and the file's SHA-256 equals
`sha256`. How-to note for a copy that isn't managed: path under `/opt/homebrew/` → ``Run `brew upgrade <formula>`.``
(`gh`, `tmux`, `herdr`, `ollama`); herdr elsewhere → ``Run `herdr update`.``; otherwise "Update it the way you
installed it."

### 3.4 Install folder (`folder.ts`)

`toolDir(cliBinDirs, pathEnv)`: the first of `cliBinDirs` that isn't `/opt/homebrew/bin`, is on `pathEnv`, and is
writable. None → the `path` row shows (state missing, action install) and gh, herdr, tmux are blocked with
"Needs the command folder first". The path row's install: `mkdir -p ~/.local/bin`, then append one marked line to
the login shell's file, after copying the file to `<dataDir>/setup/backups/<name>-<ms>` if it exists; a file with a
line containing `# added by Switchboard` isn't changed.

The shell is the account record's login shell (`dscl . -read /Users/<user> UserShell`; a GUI app's `$SHELL` can be
stale), else `$SHELL`. The file and line per shell, each shown before the click, backed up, one marked line, only on
its own click:

- **zsh:** `.zshrc` in `$ZDOTDIR` when a login zsh sets it, else `~/.zshrc`: `export PATH="$HOME/.local/bin:$PATH" # added by Switchboard`.
- **bash:** the first of `~/.bash_profile`, `~/.bash_login`, `~/.profile` that exists, as a login bash reads only
  that one; else a new `~/.bash_profile`. Never `~/.bashrc`, which macOS Terminal's login shells don't read.
- **fish:** a file of its own, `~/.config/fish/conf.d/switchboard.fish`: `fish_add_path -g $HOME/.local/bin # added by Switchboard`.
- **Any other shell:** no edit; the row shows the line and says to put it in the file that shell reads at start.

After the edit, a new login shell (`<shell> -ilc`) must have `~/.local/bin` on its PATH; only then does main's PATH
get it. Otherwise the row fails: "Added the line to <file>, but a new <shell> still doesn't have ~/.local/bin on its
PATH." 

### 3.5 Sources (`sources.ts`)

Each resolver returns `{ version, url, sha256, size, verify }` or throws with a message for the row.
`verify` is `{ teamId?: string; notarized?: boolean; deep?: boolean }`.

| Tool | Steps |
| --- | --- |
| tmux | the pin. |
| herdr | GET `https://herdr.dev/latest.json` → `version`, `assets["macos-aarch64"]`, `sha256["macos-aarch64"]`. GET `https://api.github.com/repos/herdrdev/herdr/releases/tags/v<version>`; the asset `herdr-macos-aarch64` must have `digest === "sha256:<sha256>"` and its URL must equal the manifest's. Mismatch: "herdr.dev and GitHub disagree about herdr <v>. Nothing was downloaded." |
| gh | GET `https://api.github.com/repos/cli/cli/releases/latest` → `tag_name` `v<v>`; asset `gh_<v>_macOS_arm64.zip`; asset `gh_<v>_checksums.txt` fetched and parsed (`<hex>  <name>`). If the API asset has a `digest` it must agree. `verify: { teamId: 'VEKTX9H2N7', notarized: true }`. |
| ollama | GET `https://api.github.com/repos/ollama/ollama/releases/latest`; asset `Ollama-darwin.zip`; `sha256sum.txt` parsed (`<hex>  ./<name>`). `verify: { teamId: '3MU9H2V9Y9', notarized: true, deep: true }`. |
| claude (latest only) | GET `https://downloads.claude.ai/claude-code-releases/latest` → a version (must match `^\d+\.\d+\.\d+`). |
| model (latest only) | library models only (`name[:tag]` with no `/`): GET `https://registry.ollama.ai/v2/library/<name>/manifests/<tag or latest>` with `Accept: application/vnd.docker.distribution.manifest.v2+json`; latest digest = SHA-256 of the body. Compared with `/api/tags` `digest` for that model. |

All GETs: `fetch` with a 15 s timeout, `User-Agent: Switchboard`, no credentials. The base URLs are injectable
(tests point them at the fixture server).

### 3.6 Download and verify (`fetch.ts`, `verify.ts`)

- `download(url, dest, { sha256, size?, signal, onProgress, allow })`: follows redirects by hand
  (`redirect: 'manual'`), at most 5, each `https:` and on `allow` (default: `github.com`,
  `objects.githubusercontent.com`, `release-assets.githubusercontent.com`, `herdr.dev`, `releases.herdr.dev`,
  `ollama.com`; tests add `127.0.0.1` with `http:`). Streams to `dest`, hashing as it goes; rejects on a different
  SHA-256 ("The download's SHA-256 doesn't match. Nothing was installed."), on more bytes than `size`, or on abort.
  Progress at most every 250 ms.
- `scratch(cacheDir)`: a new empty `mkdtemp` folder under `<cache>/setup/`; the caller removes it in `finally`.
- `verifyCode(path, { teamId, notarized, deep })`: runs
  `codesign --verify --strict [--deep] -R=anchor apple generic and certificate leaf[subject.OU] = "<teamId>" <path>`
  and, if `notarized`, `spctl -a -vv -t exec <path>` for an `.app`, or `spctl -a -vv -t open --context context:primary-signature <path>` for a command-line binary (`-t exec` rejects anything that isn't an app); either must exit 0 with `source=Notarized Developer ID`.
  Through the runner (argv, no shell). Failure: "<Tool>'s code signature didn't check out: <first line>".
- Extraction: zip with `ditto -x -k <zip> <dir>`; tar.gz with `tar -xzf <tgz> -C <dir>`. Before extracting a tar,
  `tar -tzf` must list only safe relative names (no `/` prefix, no `..`). The expected file must exist after
  extraction, be a regular file, and (for tmux) be the archive's only entry.

### 3.7 Installers (`install.ts`)

One function per tool, each `(ctx, source, signal, onProgress) => Promise<{ path, version, sha256 }>`, run in a
scratch folder:

- **tmux:** download the pin, extract, `chmod 755`, move to `<toolDir>/tmux`.
- **herdr:** download the binary itself, `chmod 755`, move to `<toolDir>/herdr`.
- **gh:** download the zip, `ditto`, take `gh_<v>_macOS_arm64/bin/gh`, `verifyCode`, move to `<toolDir>/gh`.
- **ollama:** download the zip, `ditto`, take `Ollama.app`, `verifyCode` (deep), move to `/Applications/Ollama.app`
  when `/Applications` is writable and there's no `Ollama.app` there, else `~/Applications/Ollama.app` (created).
  Only managed copies are ever replaced; Setup never installs Ollama over one that exists (that row is done).
- **Never overwrite:** before moving, if the destination exists and isn't the managed copy (3.3) → fail with
  "<path> already exists and Switchboard didn't put it there. Nothing was changed." Replacing a managed copy:
  move the new file next to it (`<dest>.new-<ms>`), then `rename` over it.
- After install, the tool's version is read back by running it (`--version`), and `managed.json` is updated.

### 3.8 The checklist (`checklist.ts`)

`class Setup` like `LocalModels`: `onChange(cb)`, `view(): SetupState | undefined`, `check({ latest?: boolean })`,
`act(id)`, `cancel(id)`.

- `check()` runs the local detection for every row in parallel. With `latest: true` (or when the last lookup is
  older than 6 h and `setup.checkUpdates` is on) it also runs the resolvers and fills `latest`. A resolver failure
  never fails the row: it keeps its last `latest` and the error is ignored (logged once).
- Schedule: main calls `check({ latest: true })` 60 s after start and every 6 h, only when
  `setup.checkUpdates` is on and not in tests (a `SWITCHBOARD_DATA_DIR` run, `app-paths.ts`'s `test`). The renderer calls `check()` when the screen
  opens, on window focus while it's open, and every 5 s while any row is `you` or `busy`; **Check again** calls
  `check({ latest: true })`.
- Row → state, for gh/herdr/tmux: not found → missing (install), or blocked by the path row; found and `latest`
  newer → update, with action `update` when managed, else no action and the how-to note; otherwise done.
  tmux's `latest` is always the pin's version; on macOS below `minMacos` a missing tmux is blocked "Needs macOS 15".
- claude: found and `latest` newer → update with action `terminal`, note "Runs `claude update` in a Terminal
  window." `act('claude')` opens the user's terminal app (`pickApp`, `openWindowCommand`) running
  `claude update`; missing → recheck.
- claude, automatically: `setup.autoUpdateClaude` (on by default; needs `setup.checkUpdates`): when the lookup finds a newer Claude Code,
  Switchboard runs Claude Code's own `claude update` (the copy on PATH, argv only) in the background, without a
  click. Never while a `claude update` or `claude install` already runs (`pgrep -f '(^|/)claude (update|install)( |$)'`).
  Once a version: `<dataDir>/setup/claude-auto.json` records each version's tries, so a restart doesn't run it again;
  an exit 0 counts even when Claude Code's own channel keeps it older (the row is then done, with what `claude update`
  printed). A failure backs off 1 h, then 6 h, and stops after 3 tries for that version. The row shows "Updating Claude
  Code to X…", then "Updated Claude Code to X." or failed with "Couldn't update Claude Code to X: <its last output
  line>"; `SetupState.notice` carries the same text, which the sidebar shows as a dismissible note. Off, the row's
  **Update** opens the user's terminal app running `claude update`, as before. Claude Code is still never installed.
- ghAuth: blocked "Needs gh first" while gh is missing. `act('ghAuth')` spawns
  `gh auth login --hostname github.com --git-protocol https --web` with stdin piped; it reads stderr for
  `one-time code: XXXX-XXXX`, puts it in `code`, state you, and writes `\n` to stdin, which makes gh open
  `https://github.com/login/device` in the browser. When gh exits 0 the row re-checks; non-zero → failed with its
  last stderr line. `cancel('ghAuth')` kills it.
- ollama: from `LocalModels.view()`/`ollamaSetup()`: not-installed → missing (install); not-running → you, action
  open ("Installed, but not running."); running: version from `/api/version`; `latest` newer → update with
  action open and note "Ollama updates itself: choose Restart to Update in its menu bar icon."; else done.
- model: blocked "Needs Ollama running" until Ollama runs; no model in force or not pulled → missing, action
  install → `LocalModels.pull(model ?? RECOMMENDED_MODEL.model)`, progress from `LocalModels.view().pull`;
  digest differs from the registry's → update, action update (same pull); `hf.co/…` models: done once present.
- hook: `hookPlan()`: needed and not update → missing (install → `hookApply()`); update → update (repair); else
  done. `details` carries the plan's diff (`['Change', diff]`) and settings path.
- cli: from Core's `cliNote`/`ensureInstalled` result: installed → done (`path` = the link); otherwise missing or
  update (link into an old bundle) with action install/repair → Core's existing `installCli`. In a dev run (no
  bundle) the row is blocked "Only from Switchboard in Applications".
- One action at a time per row; a second `act` on a busy row is ignored. `cancel(id)` aborts a download (scratch
  removed, row back to its state before), ghAuth, or the model pull.
- `updates` counts rows in state `update` with an action.

### 3.9 Core and IPC

- `CoreDeps.setup?: Setup`; `snapshot()` adds `...(setup && { setup })`; `onChange` emits a snapshot.
- `CoreApi` (and `ipc.ts` channels, preload, `ipc-handlers.ts`): `setupCheck(latest?: boolean): Promise<void>`,
  `setupAct(id: SetupId): Promise<void>`, `setupCancel(id: SetupId): Promise<void>`. `act` rejects with the row's
  error message so the renderer can show it; ids are validated against the `SetupId` list.
- `FakeCore`: `setup` option, a list of `SetupState`s; each `setupCheck` moves to the next; `setupAct(id)` puts the
  row through busy (progress 0 → 50% → 100%) then done, or failed when the row's fixture says `failWith`.

### 3.10 First run

`offerHookSetup` becomes `offerSetup`: the window opens on `#setup` (instead of `#hook-setup`) when `setupOffered`
is unset, or when the hook plan says `update`. `setupOffered` is set by **Not now** and when every Required row is
done. `#hook-setup` keeps working (old links). The Ollama setup card isn't drawn while the current view is setup or
while `setupOffered` is unset.

## 4. Renderer

- View kind `{ kind: 'setup' }` (`router.ts`), registered by `src/renderer/views/setup.ts`; `SCREENS` gets
  `{ kind: 'setup', label: 'Setup' }` first; `SCREEN_ARG.setup = 'setup'`. In the main pane at first run, the head
  has **Not now**; in Settings, it doesn't. Both have **Check again**.
- Layout per the visual (`docs/designs/setup-checklist.html`): summary line ("N of M ready" · "K updates"),
  groups (Required: claude, hook; Reply from Switchboard, one is enough: tmux, herdr; Updates: gh, ghAuth;
  Asking questions, optional: ollama, model; Terminal, optional: cli), the path row above all groups when present,
  remote-machines footer.
- A row: mark (`role="img"` with the state's name), name, reason, version or `from → to`, the button, note,
  progress (`<progress>` with an `aria-label`, step names, Cancel), error (`role="alert"`, Try again), Details
  (`<details>` with the `details` pairs), ghAuth's code with **Copy code** (clipboard) and **Open GitHub**.
  Button labels: install → "Install" (hook: "Install the hook"; path: "Add ~/.local/bin"; model: "Download");
  update → "Update"; repair → "Repair"; open → "Open Ollama"; recheck → "Re-check"; login → "Sign in";
  terminal → "Update". The hook row also links "Review your other notification hooks" → `navigate({ kind: 'hook' })`.
- Redraws keep focus (the `put` helper pattern from `ask-detection.ts`).
- Gear dot: `.bar .gear` gets `data-updates` and a dot while `setup.updates > 0`; the Settings nav button for Setup
  gets the same dot. `aria-label` on the gear becomes "Settings, N updates available".

## 5. Docs

README: Setup replaces "install gh with brew"; a Setup section (what it installs, from where, how it's verified,
updates). INSTALL.md: First run starts at Setup; the brew lines become "Setup installs gh for you".

## 6. Tests

- Unit (`tests/unit/setup/*.test.ts`): parseVersion and newer; detect with a fake runner and fake PATH; managed;
  toolDir; each resolver against `tests/fixtures/setup/*` served by a stub `fetch`; the checklist's row mapping for
  every state and the update rules (managed vs not, how-to notes); the path-line edit (idempotent, backup).
- Integration (`tests/integration/setup-install.int.test.ts`): an in-process HTTP server on 127.0.0.1 serving a fake
  tmux tar.gz, a fake herdr binary, a fake gh zip (made with `ditto -c -k`), their checksum files and manifests;
  temp HOME, temp bin dir. Cases: install, update of a managed copy, refuse to overwrite an unmanaged file, wrong
  checksum, oversize, redirect to a host off the allowlist, unsafe tar entry, cancel mid-download, and
  `verifyCode` failing on an ad-hoc signed fixture binary with a Team ID requirement. No real downloads. Not
  Testcontainers: the steps under test are macOS-only and the fixture server is in-process.
- e2e (`tests/e2e/setup.spec.ts`, FakeCore): first run opens Setup with Not now; rows in each state; Install →
  progress → done; failed shows its reason and Try again; Update available → Update; Settings → Setup is first;
  the gear dot shows and goes when the update is done; Not now closes it.
- `tests/impact-map.json`: `src/main/setup/**`, `src/renderer/views/setup.ts` → `tests/e2e/setup.spec.ts`,
  `tests/e2e/settings-modal.spec.ts`, `tests/e2e/hook-setup.spec.ts`.
