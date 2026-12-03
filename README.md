<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/logo-lockup-dark.svg">
    <img src="build/logo-lockup.svg" alt="Switchboard" width="300" height="60">
  </picture>
</h1>

Switchboard is a macOS menu bar app and window that collects your Claude Code sessions in one place, on this Mac
and on remote machines over SSH. It shows what each agent is waiting on you for, oldest first, keeps each
session's conversation as a thread, and lets you answer or reply without finding the right terminal. Lavish
reviews open in a tab next to the session that made them.

## Installing

New to this? [docs/INSTALL.md](docs/INSTALL.md) walks through it step by step, from download to uninstall.

What's coming, such as more coding agents and model providers, is in [ROADMAP.md](ROADMAP.md).

1. Download the DMG for your Mac from the latest release in this repo: `Switchboard-<version>-arm64.dmg` for Apple
   silicon (M1 or newer), `Switchboard-<version>-x64.dmg` for Intel (releases before Intel builds began have only the arm64 one).
2. Open the DMG and drag Switchboard onto the Applications link.

### The first open

Switchboard isn't signed with an Apple Developer ID yet, so macOS blocks it the first time:

1. Open Switchboard from Applications. macOS says it can't check it; click Done.
2. Go to System Settings → Privacy & Security, scroll down, and click Open Anyway next to Switchboard.
   (Or right-click Switchboard in Applications, choose Open, then Open again.)

You do this once. Updates that Switchboard installs itself open without it.

## Setup

The first window opens on Setup, and it's the first screen in Settings (Command-comma) after that. It checks what
Switchboard needs on this Mac, ticks what's ready, and has at most one button per item. Nothing installs until you
click, and each item says what it will download, how it's checked and where it goes. No Homebrew, no sudo. Not now
closes it; it stops opening by itself once Claude Code and the hook are both ready.

| Item | Installed from | Checked by | Goes to |
| --- | --- | --- | --- |
| Claude Code | never installed: a link to Anthropic's install page, then Re-check | | |
| Switchboard hook | the change shown in the row | a backup of the file first | `~/.claude/settings.json` (made if missing) |
| tmux | the tmux project's own build on GitHub (`tmux/tmux-builds`), the version this Switchboard pins | the SHA-256 built into Switchboard | `~/.local/bin` |
| herdr | `herdr.dev/latest.json`, then its GitHub release | the SHA-256 in `latest.json` and on GitHub must agree | `~/.local/bin` |
| gh | its GitHub release (`cli/cli`) | `checksums.txt`, GitHub's code signature and Apple's notarization | `~/.local/bin` |
| GitHub sign-in | `gh auth login --web`; the one-time code shows in the row, with Copy code and Open GitHub | gh | gh's keychain entry |
| Ollama | its GitHub release (`ollama/ollama`) | `sha256sum.txt`, Ollama's code signature and Apple's notarization | `/Applications` (or `~/Applications`) |
| Ollama model | Ollama's own download | Ollama | Ollama |
| AWS CLI | AWS's pkg, `awscli.amazonaws.com/AWSCLIV2-<version>.pkg`, the version `CHANGELOG.rst` names | `pkgutil --check-signature` (Developer ID Installer, Team ID 94KV3E626L, notarized) and `spctl -t install`; AWS publishes no checksum | `~/.local/share/aws-cli`, for you only (`installer -target CurrentUserHomeDirectory`), with `aws` and `aws_completer` linked into `~/.local/bin` |
| AWS sign-in | `aws configure sso --profile <name>` in a Terminal window, for a profile a machine or Bedrock uses that doesn't exist yet | the AWS CLI | the AWS CLI's own files |
| `switchboard` command | inside the app | | a link on your PATH (see Terminal command) |

`~/.local/bin` stands for the first folder on your PATH that can take new commands. When there's none, a Command
folder item comes first: it makes `~/.local/bin` and adds a line ending `# added by Switchboard` to the file your
login shell reads, after a backup: `~/.zshrc` for zsh (in `$ZDOTDIR` when that's set); for bash the first of
`~/.bash_profile`, `~/.bash_login` and `~/.profile` that exists, else a new `~/.bash_profile`; for fish its own
`~/.config/fish/conf.d/switchboard.fish`. The shell is the one your account is set to. For any other shell it shows
the line for you to add. It only counts as done once a new login shell has the folder on its PATH. Downloads go to a fresh folder under `~/Library/Caches/Switchboard/setup/`,
are checked, and only then moved into place. Setup never overwrites a file it didn't put there; the item stops and
says what's in the way.

Updates: Setup looks for newer versions a minute after Switchboard starts, every 6 hours, and when you click Check
again, and shows "Update available: X → Y". A dot on the Settings gear means updates are waiting. Nothing updates by
itself. Update replaces only copies Setup installed (it records them in
`~/Library/Application Support/Switchboard/setup/managed.json`); for your own copies it says how to update them, such
as `brew upgrade tmux`. A newer tmux comes with a Switchboard release, Ollama updates itself from its menu bar icon,
and Claude Code updates itself: when a newer one is out, Switchboard runs Claude Code's own `claude update` in the
background (once a version, never while one is already running, backing off after a failure) and says what happened in
the row and in a note in the sidebar. Turn that off with `setup.autoUpdateClaude`; then the row's Update runs it in a
Terminal window. Turn the lookups off with `setup.checkUpdates`. Everything else updates only when you click.
Remote machines aren't checked: install Claude Code and tmux or herdr on each one yourself.

### AWS

Remote machines reached through AWS SSM, and Bedrock with an AWS profile, stop when the AWS SSO sign-in runs out.
The AWS sign-in item shows only when a machine's ProxyCommand or Bedrock names a profile; the profiles come from
`aws configure list-profiles`. When a sign-in runs out, the machine's ask, its sidebar notice, the menu bar and the
notification open **Sign in to AWS**. It says which profile and SSO session it uses and which other signed-out
machines (and ask detection) the same sign-in covers, then runs `aws sso login --profile <name>` on this Mac. Your
browser opens; the one-time code shows in the dialog with Copy code, Open the page again and Cancel. Afterwards every
signed-out machine is checked again, and ask detection starts afresh. When Bedrock's sign-in runs out, ask detection
is rules only until you sign in: Model settings says so, with its own **Sign in to AWS**, and a notification says it
once. A profile that doesn't exist yet gets **Set up AWS sign-in**, which opens `aws configure sso` in Terminal.
Switchboard never reads `~/.aws` and never logs or keeps a token: only profile and SSO session names, and the one-time
code while it shows.

## Updates

Switchboard checks this repo's GitHub releases a minute after it starts, every 6 hours after that, and when you
pick Check for updates in its menu bar item. It downloads the zip for the Mac it runs on (`-arm64.zip` or
`-x64.zip`; an Intel copy running under Rosetta takes the arm64 one). A newer version is downloaded and checked, then offered as
"Switchboard X is ready" with Restart now, Install when I quit, or Later.

Updates install themselves. Until the next version, the updater downloads through your own GitHub CLI login, and
Switchboard stores no token: Setup installs gh and signs it in for you (its GitHub CLI and GitHub sign-in items), or
install it yourself (`brew install gh`) and run `gh auth login`. The
download itself needs neither: anyone can get the newest `.dmg` from
[Releases](https://github.com/wpsmith/switchboard/releases/latest).

If a check fails (gh missing, not signed in, or offline), it fails quietly and the sidebar's Settings
section says why. Setup's GitHub items say which part is missing. A copy of the app it replaced is kept at
`~/Library/Application Support/Switchboard/updates/previous.app`.

## Terminal command

Opened from Applications, Switchboard links its `switchboard` command into the first of `/opt/homebrew/bin`,
`/usr/local/bin` (Homebrew on Intel), `~/.local/bin` and `~/bin` that is on your PATH and that you can write to, and says so with an Undo. It never
replaces or shadows anything: if `switchboard` already means something in your shell, it leaves it and tells
you what it is. Each launch puts the link back if it's missing or points at an older copy of the app.

Install and Uninstall are in All settings (Terminal command) and in the menu bar item. Uninstall, or Undo, sets
`"cli.installed": false` in settings.json, and Switchboard doesn't reinstall until you click Install again.

To link it by hand instead:

```sh
ln -s "/Applications/Switchboard.app/Contents/Resources/bin/switchboard" /opt/homebrew/bin/switchboard
```

For a shorter name, set `cli.shortName`, such as `"sb"`. Switchboard first checks that the name means nothing
yet in your login shell (no program, alias, function, builtin or reserved word), then adds a second link next
to `switchboard`. If something else takes the name later, it warns and changes nothing. Clearing the setting
removes the link.

## Developing

```sh
npm install
npm run dev          # run from source; the dev build never checks for updates
npm run typecheck
npm test             # unit tests
npm run test:int     # integration tests (Docker for the SSH ones)
npm run build && npm run test:e2e
npm run pack         # an unsigned dist/mac-arm64/Switchboard.app for this Mac
```

## Testing

A full gate (unit, integration, build, e2e, acceptance) takes 20 to 40 minutes, and most changes need only part of it.

```sh
npm run test:impact                    # the tests this branch's changes can break (since its merge-base with main)
npm run test:impact -- --dry-run       # print the plan only
npm run test:impact -- --base <ref>    # changes since <ref> instead
npm run test:impact -- --files a b     # these paths instead of git's
npm run test:full                      # every suite
```

`test:impact` always runs the typecheck. Unit and integration tests come from `vitest related` (the tests that
import a changed file); e2e and acceptance specs come from `tests/impact-map.json`, which maps source globs to
spec globs, and a selected spec adds a build. So does a unit or integration test that reads the build
(`build-monaco`, `build-scan-worker`, `cli.int`), and the build always runs right after the typecheck, before any
tests, so none of them reads a previous build's `out/`. Changed test files always run. Changes only under `docs/` or to
`*.md` run the typecheck alone. It runs everything instead, and says why, when a risky shared file changes
(`src/shared/types.ts`, `src/shared/ipc.ts`, `src/preload/`, `src/main/index.ts`, `core.ts`, `fake-core.ts`,
`store/db.ts`, `send/`, `transcript/parse.ts`, `package.json`, the lockfile, the build and test configs, the
e2e and acceptance harnesses or stubs), or when a changed file matches no rule in the map. A new spec, or a new
file under `src/`, needs a rule in the map: `tests/unit/test-impact.test.ts` fails until it has one.

The heavy steps (integration, build, e2e, acceptance, a whole unit run) go through the gate lock,
`scripts/gate-lock.sh`: at most 2 heavy runs on this Mac at once, across every checkout (`SB_GATE_SLOTS` changes
the 2). Wrap any heavy command you run by hand the same way, `sh scripts/gate-lock.sh npm run test:e2e`. It is
re-entrant: what it runs gets `SB_GATE_HELD=1`, and a nested call just runs its command, so
`sh scripts/gate-lock.sh npm run test:impact` holds one slot for the whole run instead of a second one per step
(two such runs used to deadlock). While every slot is busy it prints `gate-lock: all 2 slots busy …; waiting` once
on stderr. `SB_GATE_WAIT_MAX=<seconds>` gives up with exit 75 instead of waiting for good.

Merges into `main` go one at a time through the main lock, `scripts/main-lock.sh`:

```sh
sh scripts/main-lock.sh acquire <owner>   # waits (saying so once) until main is free; at once if <owner> holds it
sh scripts/main-lock.sh status <owner>    # "free", or "held by <owner> since <epoch seconds>"
sh scripts/main-lock.sh release <owner>   # only its owner can release it (exit 1 otherwise)
```

It is a folder, `/tmp/switchboard-main.lock`, with `owner` and `since` files in it; one older than 3 hours is taken
over as stale. Both locks keep their state under `/tmp`, so a restart frees them.

Agents should call both scripts from the main checkout directly: `sh <main checkout>/scripts/gate-lock.sh …` and
`sh <main checkout>/scripts/main-lock.sh …`. The older names `/tmp/sb-gate-lock.sh` and `/tmp/sb-main-lock.sh` are
optional shims: `/tmp` is wiped on restart, and if they are put back they should only hand over, as in
`exec sh <main checkout>/scripts/main-lock.sh "$@"`.

A failing integration, e2e or acceptance test gets one retry, because a busy Mac fails a few on load alone. Unit
tests, the typecheck and the build get none. A pass on the retry counts as a pass, but the run ends with a
`FLAKY:` list of every test that needed it, and a full pass writes that list to
`.superpowers/last-full-gate-flaky`, beside the record (empty when nothing was flaky). A test that keeps showing
up there is a real bug to fix, not noise.

An e2e or acceptance step also passes when every test passed (or passed on its retry) and the only errors outside
any test were teardown timeouts: Electron closing slowly on a loaded Mac after its tests were done ("Worker teardown
timeout", or a worker fixture's "timeout … during teardown"). Each such error is listed under `FLAKY:` with the spec
its worker ran last, so a real leak still shows. Any other error outside a test, or any failed test, fails the step.
Playwright's teardown timeout is the project's test timeout, so the e2e project's is 90 s.

The rule for merges to `main`: run `test:impact` for each merge, and a full run (`test:full`, or a
`test:impact` that escalated) at least every 5th version and whenever `test:impact` escalates. A full run
that passes is recorded in `.superpowers/last-full-gate` of the main checkout (git-ignored), with the commit it
ran on, but only when that commit is on main's own first-parent line and the tree had no uncommitted changes outside
`docs/`. A branch's full pass, in any worktree, is never recorded, even once the branch is merged. `npm run ship`
refuses, before it bumps anything, when there is no record, its commit is not on main's first-parent line, or it is
more than 5 versions behind the version it ships; run `npm run test:full` on main, then ship again.
`--require-full-every N` changes the 5.

## Shipping and releasing

Every merge into `main` is a new minor version, and every version is a tag and a GitHub release. Right after a
merge, run this from a clean `main` (`npm run release` is the same command):

```sh
npm run ship                     # 0.1.0 -> 0.2.0: tag, build, install in /Applications, release
npm run ship -- --no-bump        # build, install and release the current version
npm run ship -- --release-only [<version>]  # push and release a version (default: the current one) from dist/
npm run ship -- --release-pending          # release every tag that has no published release, newest first
npm run ship -- --dry-run        # print every step without running any
```

The script:

1. refuses unless the working tree is clean (changes under `docs/` are allowed) and on `main`;
2. refreshes the bundled Claude Code settings schema, in a commit of its own when it changed;
3. bumps the minor version in a `chore: version <x.y.z>` commit that also adds the version's
   [CHANGELOG.md](CHANGELOG.md) entry, made from the commits since the last tag (`feat` is Added, `perf` and
   `refactor` are Changed, `fix` is Fixed; `chore`, `test` and merges are left out), and tags it `v<x.y.z>`;
4. builds the app, `Switchboard-<version>-arm64.dmg` (the app and an Applications link) and
   `Switchboard-<version>-arm64.zip` (what the updater downloads) in `dist/`;
5. quits the installed app, moves it to `~/Library/Application Support/Switchboard/app-backups/`, installs
   the new build in `/Applications` and reopens it. The newest 3 backups are kept; older ones go to the
   Trash. If the install fails, the old app is put back;
6. pushes `main` and the tag, then starts the upload of the GitHub release with both files in the
   background and returns, so the next merge doesn't wait on it (the upload can take most of an hour). Its
   log is `~/Library/Logs/Switchboard/release-<version>.log`; its notes are the changelog entry and how to
   install. Uploads run one at a time, the newest waiting version first (so the updater gets the current
   build soonest; older ones fill in after). Each makes a
   draft, uploads the DMG and then the zip, retrying each step up to 5 times with growing pauses (1, 4, 9 and
   16 minutes, spent out of the queue so the next upload goes meanwhile), then publishes the release. A draft left by a failed upload is carried on from where it
   stopped, a published release is left alone, and the highest published version is marked latest.

If the push or the upload fails, the installed app stays, and `npm run ship -- --release-only <version>`
(printed with the failure) publishes that version later without making a new one. If the build fails with
`connect EBADF` (Node can't download electron-builder's 7zip and dmgbuild tools), ship prints the `curl`
commands that put them in electron-builder's cache. Only one ship runs at a time. It needs `gh` signed in with
permission to push to and create releases in this repo.

### Signing and notarization

Without a Developer ID the release is unsigned, as above. When there is one, set both of these before
`npm run ship`, and the script signs the app with that identity and notarizes it with Apple:

- `SWITCHBOARD_SIGN_IDENTITY`: the Developer ID Application identity in your keychain, for example
  `Developer ID Application: Your Name (TEAMID1234)` (see `security find-identity -v -p codesigning`);
- `SWITCHBOARD_NOTARY_PROFILE`: a notarytool keychain profile, made once with
  `xcrun notarytool store-credentials <profile> --apple-id <id> --team-id <team>`.

If only one of them is set, the release is built unsigned.
