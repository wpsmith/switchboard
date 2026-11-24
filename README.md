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

1. Download `Switchboard-<version>-arm64.dmg` from the latest release in this repo (Apple silicon Macs).
2. Open the DMG and drag Switchboard onto the Applications link.

### The first open

Switchboard isn't signed with an Apple Developer ID yet, so macOS blocks it the first time:

1. Open Switchboard from Applications. macOS says it can't check it; click Done.
2. Go to System Settings → Privacy & Security, scroll down, and click Open Anyway next to Switchboard.
   (Or right-click Switchboard in Applications, choose Open, then Open again.)

You do this once. Updates that Switchboard installs itself open without it.

## Updates

Switchboard checks this repo's GitHub releases a minute after it starts, every 6 hours after that, and when you
pick Check for updates in its menu bar item. A newer version is downloaded and checked, then offered as
"Switchboard X is ready" with Restart now, Install when I quit, or Later.

The repo is private, so updates use your own GitHub CLI login, and Switchboard stores no token:

- you need access to this repo;
- install the GitHub CLI (`brew install gh`) and sign in with `gh auth login`.

If a check fails (gh missing, not signed in, no access, or offline), it fails quietly and the sidebar's Settings
section says why. A copy of the app it replaced is kept at
`~/Library/Application Support/Switchboard/updates/previous.app`.

## Terminal command

Opened from Applications, Switchboard links its `switchboard` command into the first of `/opt/homebrew/bin`,
`~/.local/bin` and `~/bin` that is on your PATH and that you can write to, and says so with an Undo. It never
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

## Shipping and releasing

Every merge into `main` is a new minor version, and every version is a tag and a GitHub release. Right after a
merge, run this from a clean `main` (`npm run release` is the same command):

```sh
npm run ship                     # 0.1.0 -> 0.2.0: tag, build, install in /Applications, release
npm run ship -- --no-bump        # build, install and release the current version
npm run ship -- --release-only [<version>]  # push and release a version (default: the current one) from dist/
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
   install. One upload per version runs at a time, a release that already exists is left alone, and when
   it finishes the highest published version is marked latest.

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
