# Setup and onboarding screen (design, 2026-12-01)

Status: approved. Visual: [setup-checklist.html](setup-checklist.html). Spec:
[../specs/2026-12-01-setup-checklist-design.md](../specs/2026-12-01-setup-checklist-design.md).

## What it is

One screen, **Setup**, that lists everything Switchboard leans on, checks each one, ticks what is ready, shows the
installed version, and has one **Install** or **Update** button per item it can act on. It opens on first run and
lives in Settings as the first screen. Installs and updates never use Homebrew, never use sudo, never run on their
own, and say what they will download and where it goes before the click.

Decisions (user, 2026-12-01 and 02): tmux is the tmux org's own prebuilt (`tmux/tmux-builds`), pinned by SHA-256 and
fetched over HTTPS; Claude Code is never installed, but updates itself with its own `claude update`; every other row
tracks updates and applies them in the app on a click, and only to copies the checklist installed.

## Rows

| Row | Reason shown | Needed? | Install | Update |
| --- | --- | --- | --- | --- |
| Claude Code | Switchboard watches your Claude Code sessions. | Required | none: a link to Anthropic's install page, and Re-check | automatic: its own `claude update`, in the background (`setup.autoUpdateClaude`) |
| Switchboard hook | Claude Code tells Switchboard when a session stops or needs you. | Required | the existing plan and diff | Repair (the existing "Update the hook") |
| tmux | tmux lets you reply to sessions from Switchboard. | One of tmux or herdr | pinned prebuilt | when the app's pin is newer |
| herdr | herdr lets you reply to sessions from Switchboard, with agent status built in. | One of tmux or herdr | herdr's release | herdr's release |
| GitHub CLI (`gh`) | Switchboard uses it to download its own updates. | Recommended | GitHub's release | GitHub's release |
| GitHub sign-in | Updates come from a private repo, so `gh` must be signed in with access to it. | Recommended | `gh auth login --web` | – |
| Ollama | Runs a local model that spots when an agent asks you something. Nothing leaves this Mac. | Optional | Ollama's release | Ollama's own updater (pointed to) |
| Ollama model | The model that reads agent messages. | Optional | the existing pull | the existing pull, when the tag has a newer digest |
| `switchboard` command | Open and control Switchboard from Terminal. | Optional | the existing link | Repair |

A **Command folder** row comes first when no bin folder on PATH can take a command (see Install folder).

## Detection

Every command runs through the login-shell PATH that main already merges into `process.env`
(`src/main/login-path.ts`), with a 5 s timeout. A check never installs, starts or changes anything.

| Row | Installed | Version |
| --- | --- | --- |
| Claude Code | `claude` on PATH | `claude --version` → `x.y.z (Claude Code)` |
| tmux | `tmux` on PATH | `tmux -V` → `tmux 3.8` |
| herdr | `herdr` on PATH | `herdr --version` → `herdr 0.9.5`; below 0.9.1 (what `tests/fixtures/herdr-agent-get.json` came from) counts as "too old". The separate Herdr app's `herdr-core`/`hc` doesn't count: Switchboard calls `herdr agent …` and `herdr pane …` |
| gh | `gh` on PATH | `gh --version` → `gh version 2.106.0 (…)` |
| GitHub sign-in | – | `gh auth status --hostname github.com`, then `gh api repos/<slug> --silent`: signed out / no access / ready |
| Ollama | existing `ollamaInstalled()` / `ollamaSetup()` | `GET /api/version` while running |
| Ollama model | existing `ollamaSetup()` | the tag's digest from `GET /api/tags` |
| hook | `hookPlan()` | `needed` false = current; `update` true = outdated |
| `switchboard` command | the existing `ensureInstalled` result and `cliNote` | – |

**Managed or not.** The checklist records what it installed in `<dataDir>/setup/managed.json`:
`{ tool, path, version, sha256 }`. A tool is *managed* when the copy on PATH is that path and its SHA-256 still
matches. Only a managed copy gets an **Update** button. A copy the user put there some other way shows the update
and how to apply it themselves: `brew upgrade gh` when it's under `/opt/homebrew`, `herdr update` for herdr, and
otherwise "Update it the way you installed it". It is never overwritten.

## Updates

- **When.** Latest versions are looked up with Switchboard's own update check: a minute after start and every
  6 hours, and on **Check again**. Off when `setup.checkUpdates` is false (All settings, "Check for dependency
  updates", on by default). Opening the screen re-runs the local detection, not the network lookups, unless the
  last lookup is more than 6 hours old.
- **Where.** The row shows "Update available: 2.105.0 → 2.106.0". A dot on the gear and on Settings → Setup while
  any managed or actionable update is waiting. Nothing ever updates by itself.
- **gh, herdr.** The same source and verification as their install; the managed file is replaced in place (a new
  file is verified in the temp folder, then renamed over the old one).
- **tmux.** Pinned in the app (`src/main/setup/pins.json`: version, URL, sha256). A new tmux comes only with a
  Switchboard release that bumps the pin; then the managed copy shows "Update available". Nothing unpinned ever
  runs.
- **Ollama.** The running version from `/api/version` against Ollama's latest GitHub release. The update is
  Ollama's own: "Ollama updates itself: choose Restart to Update in its menu bar icon", with **Open Ollama**.
  Switchboard never replaces or quits Ollama.app.
- **Ollama model.** For a library model (`qwen3`, `qwen3:8b`; not `hf.co/…`), the digest from `/api/tags` against
  the registry manifest's digest (`https://registry.ollama.ai/v2/library/<name>/manifests/<tag>`, SHA-256 of the
  manifest body). Different means "A newer qwen3 is available"; **Update** is the existing pull.
- **Claude Code.** `claude --version` against `https://downloads.claude.ai/claude-code-releases/latest`. It updates
  itself (user, 2026-12-02: "always auto-update Claude"): `setup.autoUpdateClaude` (on by default; needs `setup.checkUpdates`): when the lookup finds a newer Claude Code,
  Switchboard runs Claude Code's own `claude update` (the copy on PATH, argv only) in the background, without a
  click. Never while a `claude update` or `claude install` already runs (`pgrep -f '(^|/)claude (update|install)( |$)'`).
  Once a version: `<dataDir>/setup/claude-auto.json` records each version's tries, so a restart doesn't run it again;
  an exit 0 counts even when Claude Code's own channel keeps it older (the row is then done, with what `claude update`
  printed). A failure backs off 1 h, then 6 h, and stops after 3 tries for that version. The row shows "Updating Claude
  Code to X…", then "Updated Claude Code to X." or failed with "Couldn't update Claude Code to X: <its last output
  line>"; `SetupState.notice` carries the same text, which the sidebar shows as a dismissible note. Off, the row's
  **Update** opens the user's terminal app running `claude update`, as before. Claude Code is still never installed.
- **Hook, `switchboard` command.** Outdated (hook points at another copy of the app; the link points into an old
  bundle or is gone) shows **Repair**, which is the existing apply/install call.

## Install folder

Downloaded tools go in the first of `~/.local/bin`, `~/bin` that is on the login PATH and writable: the
`cliBinDirs` logic minus `/opt/homebrew/bin`, so nothing lands in a prefix Homebrew manages.

If neither is on PATH, the **Command folder** row says "Make ~/.local/bin a command folder".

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

The rows that need it say "Needs the command folder first" until it's done. If the destination file already exists
and isn't the managed copy, the install stops and says what is there.

## Install and update sources

Shared rules:

- HTTPS only. Redirects are followed only to `github.com`, `objects.githubusercontent.com`,
  `release-assets.githubusercontent.com`, `herdr.dev`, `ollama.com`.
- Each download goes to a new empty folder under `~/Library/Caches/Switchboard/setup/`, is checked there, and only
  then is moved into place. The folder is always removed.
- SHA-256 against the publisher's checksum, plus the macOS code signature with a pinned Team ID wherever the
  publisher signs, plus `spctl` for notarized ones.
- No sudo, no admin prompt, nothing written outside the user's home except `/Applications` when it's writable.
- The row shows, before the click: version, size, source host, how it's checked, where it goes. **Details** opens
  the exact URLs, checksums and paths.
- Steps are reported: Downloading (bytes of total), Checking, Installing, Done; or Failed with the reason. Cancel
  works during a download.

| Row | Source | Verified by | Goes to |
| --- | --- | --- | --- |
| tmux | the pin: `https://github.com/tmux/tmux-builds/releases/download/v3.8/tmux-3.8-macos-arm64.tar.gz` (726 KB) | SHA-256 `ec926bbf28ddf55d0dc7c9791d43e03e251ddab392d763f7fbb38d4b8408d051`, baked into the app; the archive must hold exactly one file, `tmux` | `<bin>/tmux` |
| herdr | `https://herdr.dev/latest.json` (the manifest herdr's own `install.sh` and `herdr update` use) → `github.com/herdrdev/herdr/releases/download/v<v>/herdr-macos-aarch64` (≈22 MB) | SHA-256 from `latest.json` must equal the GitHub release asset's `digest`. Ad-hoc signed only, so the checksum is the whole check, and Details says so | `<bin>/herdr`, where herdr's installer puts it |
| gh | `api.github.com/repos/cli/cli/releases/latest` → `gh_<v>_macOS_arm64.zip` (≈14 MB) and `gh_<v>_checksums.txt` | SHA-256 from `checksums.txt`; `codesign --verify --strict -R='anchor apple generic and certificate leaf[subject.OU] = "VEKTX9H2N7"'` (GitHub); `spctl -a -t exec` | `bin/gh` from the zip to `<bin>/gh` |
| GitHub sign-in | – | – | `gh auth login --hostname github.com --git-protocol https --web`: the row shows the one-time code it prints, **Copy code** and **Open GitHub**. gh keeps the token in the keychain; Switchboard never sees it |
| Ollama | `api.github.com/repos/ollama/ollama/releases/latest` → `Ollama-darwin.zip` (≈230 MB) and `sha256sum.txt` (the release `ollama.com/download/Ollama-darwin.zip` redirects to) | SHA-256 from `sha256sum.txt`; `ditto -x -k` to unzip (keeps the bundle's signature); `codesign --verify --deep --strict` with Team ID `3MU9H2V9Y9`; `spctl -a -t exec` | `/Applications/Ollama.app` if writable, else `~/Applications/Ollama.app`. Then **Open Ollama** (existing). Ollama may offer to link its CLI into `/usr/local/bin` with an admin prompt; Switchboard doesn't need it |

### tmux: which prebuilt

**Pick: `tmux/tmux-builds`, the tmux GitHub organisation's own binary builds.**

- *Publisher.* The `tmux` org on GitHub, the same org as `tmux/tmux`. Contributors include tmux's author and its
  co-maintainer.
- *Build.* Public GitHub Actions workflow (`.github/workflows/create-release.yml`) on GitHub-hosted `macos-15`
  runners, from the official tmux release tarball, with libevent 2.1.12, ncurses 6.5 and utf8proc 2.11.2 linked
  statically (`versions.env`).
- *Checksums.* GitHub's per-asset SHA-256 digest. The copy downloaded for this design matched it.
- *Linkage.* `otool -L` on that copy: `/usr/lib/libSystem.B.dylib` and `/usr/lib/libresolv.9.dylib`, nothing
  else. No Homebrew libraries. terminfo from `/usr/share/terminfo`; `tmux-256color` is there on current macOS.
- *Limits.* Ad-hoc signed, no Developer ID, no attestation, no separate checksum file; its build scripts don't check
  their own source tarballs' checksums; it needs macOS 15 or later (`minos 15.0`). The pin is what makes it safe to
  use: the app accepts only the file whose SHA-256 it carries. On macOS 14 the row says "Needs macOS 15".

Rejected: tmux's own releases (source only); Homebrew bottles (need brew's `/opt/homebrew` layout and its
dylibs); MacPorts (an admin `.pkg`, `/opt/local`); conda-forge (its own library stack); building on the Mac (needs
the Xcode Command Line Tools).

## UI

- **Where.** A new Settings screen, **Setup**, first in the list above All settings (`settings.open setup`). The
  usual `.head` and `.nset` layout.
- **First run.** The window opens on Setup in the main pane, where the Claude Code hook screen opens today. Setup
  wraps the hook screen: the hook row shows the same plan and diff, and **Review your other notification hooks**
  opens the existing hook screen for Replace, Remove or Keep. The case that opens the hook screen at any start (the
  hook runs another copy of the app) opens Setup instead, with the hook row on Repair. The Ollama card doesn't show
  while Setup is open or on first run.
- **Groups.** Required (Claude Code, hook) · Reply from Switchboard: one is enough (tmux, herdr) · Updates (gh,
  sign-in) · Asking questions (Ollama, model) · Terminal (`switchboard` command). A summary line at the top: "5 of 9
  ready · 2 updates".
- **A row.** State mark, name and reason, version on the right, one button. While missing, one line of plan and a
  **Details** disclosure.
- **States.** *Checking*; *Missing* (Install); *Installing* or *Updating* (progress, steps, Cancel); *Failed* (the
  reason, Try again); *Needs you* (Ollama not running, the sign-in code); *Blocked* ("Needs gh first", "Needs the
  command folder first", "Needs macOS 15"); *Update available* (from → to, Update, or how to update it yourself);
  *Done* (version).
- **No Install all and no Update all.** One click per item. **Not now** closes first-run Setup and sets
  `setupOffered`; Settings → Setup is always there.
- **Accessibility.** Rows are list items with their state in text; progress is a labelled `<progress>`; changes go
  through `role="status"`, failures through `role="alert"`.

## Remote machines

Local only. A line at the bottom: "Remote machines: install Claude Code and tmux or herdr on each one yourself.
Switchboard reads them over SSH."

## Out of scope

Uninstalling tools; Intel Macs; remote installs; checking the manifest GPG signature of anything.

## Testing

- Unit: each detector against a fake runner; version parsing; managed-or-not; each source resolver against
  captured manifests in `tests/fixtures/setup/`; the install planner (URL, checksum, destination, folder choice,
  refusal to overwrite); update availability.
- Integration: a local HTTP fixture server serving fake archives and checksum files (good, wrong checksum,
  truncated, redirect to a host off the allowlist) and a temp HOME; the code-signature check against an ad-hoc
  signed fixture binary with a requirement that must fail. No real downloads. Testcontainers doesn't fit: the steps
  are macOS-only (`codesign`, `spctl`, `ditto`) and the fixture server is an in-process Node server.
- e2e (FakeCore): first run opens Setup; every state renders; Install → progress → done; a failure shows its
  reason; Update available → Update; Not now; Settings → Setup; the gear dot.
