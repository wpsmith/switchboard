#!/usr/bin/env bash
# Ships and releases a build after each merge into main: npm run ship [-- --dry-run] [-- --no-bump] [-- --release-only]
# (`npm run release` is the same command.) Refreshes the bundled settings schema, bumps the minor version in a commit
# that also adds its CHANGELOG.md entry, tags it v<version>, builds the app with the DMG and the zip the updater uses,
# quits the installed app, backs it up, installs the new one in /Applications and reopens it, then pushes main and the
# tag and creates the GitHub release. Signs and notarizes only when SWITCHBOARD_SIGN_IDENTITY and
# SWITCHBOARD_NOTARY_PROFILE are both set.
# --dry-run prints each step instead of running it. --no-bump ships the current version (tagging it if it has no tag).
# --release-only pushes and releases the current version from the DMG and zip already in dist/, building nothing.
# --require-full-every N refuses to ship when the last full test run is more than N versions back (else it warns at 5).
set -euo pipefail

dry=0
bump=1
release_only=0
full_every=5
require_full=0
next=''
for a in "$@"; do
  if [ "$next" = every ]; then full_every=$a; require_full=1; next=''; continue; fi
  case "$a" in
    --dry-run) dry=1 ;;
    --no-bump) bump=0 ;;
    --release-only) bump=0; release_only=1 ;;
    --require-full-every) next=every ;;
    --require-full-every=*) full_every=${a#*=}; require_full=1 ;;
    *) echo "usage: npm run ship [-- --dry-run] [-- --no-bump] [-- --release-only] [-- --require-full-every N]" >&2; exit 2 ;;
  esac
done
case "$next$full_every" in every* | '' | *[!0-9]*) echo "ship: --require-full-every needs a number" >&2; exit 2 ;; esac
# `npm run ship --dry-run` (no `--`) gives the flag to npm, which passes it on only as npm_config_dry_run.
[ "${npm_config_dry_run:-}" = true ] && dry=1

cd "$(dirname "$0")/.."

APP=/Applications/Switchboard.app
BIN="$APP/Contents/MacOS/Switchboard"
BUILT=dist/mac-arm64/Switchboard.app
BACKUPS="$HOME/Library/Application Support/Switchboard/app-backups"
LOCK=/tmp/switchboard-ship.lock
KEEP=3
SLUG=wpsmith/switchboard
# This Mac's ssh key isn't loaded and the GITHUB_TOKEN in the environment can't write, so git and gh use gh's own login.
PUSH=(env -u GITHUB_TOKEN git -c http.postBuffer=524288000 -c credential.helper= -c 'credential.helper=!env -u GITHUB_TOKEN gh auth git-credential' push -q "https://github.com/$SLUG.git")
GH=(env -u GITHUB_TOKEN gh)

say() { echo "ship: $*"; }
die() { echo "ship: $*" >&2; exit 1; }
# Prints a command the way a shell would read it back (as release.sh does).
show() {
  local out=() a
  for a in "$@"; do
    case "$a" in
      '' | *[!A-Za-z0-9_./=:,@%+-]*) out+=("'${a//\'/\'\\\'\'}'") ;;
      *) out+=("$a") ;;
    esac
  done
  printf '%s\n' "${out[*]}"
}
run() { if [ "$dry" = 1 ]; then show "$@"; else "$@"; fi; }
running() { pgrep -f "^$BIN" >/dev/null; }
quit_done() { ! running; }
plist() { plutil -extract "$1" raw "$2/Contents/Info.plist"; }
# Moves a path to the Trash, never deleting it; a name already in the Trash gets a timestamp.
trash() {
  local dest="$HOME/.Trash/$(basename "$1")"
  [ -e "$dest" ] && dest="${dest%.app} $(date +%Y%m%d%H%M%S).app"
  run mv "$1" "$dest"
}
# Waits up to $1 seconds for the command after it to succeed.
wait_for() {
  local n=$1; shift
  while ! "$@"; do
    n=$((n - 1)); [ "$n" -le 0 ] && return 1
    sleep 1
  done
}

# The full test gate: npm run test:impact runs part of the suites per merge; a full run (npm run test:full, or an
# escalated test:impact) records "<version> <sha> <time>" in .superpowers/last-full-gate of the main checkout.
# Warns, or with --require-full-every refuses, when $1 is more than $full_every minor versions past that record.
full_gate_check() {
  local file last msg
  file="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.superpowers/last-full-gate"
  last=$(cut -d' ' -f1 "$file" 2>/dev/null || true)
  if [ -z "$last" ]; then
    msg="no full test run is recorded in $file"
  else
    local major minor lmajor lminor
    IFS=. read -r major minor _ <<<"$1"
    IFS=. read -r lmajor lminor _ <<<"$last"
    if [ "$major" = "$lmajor" ] && [ $((minor - lminor)) -le "$full_every" ]; then
      say "the last full test run was at $last"
      return 0
    fi
    msg="the last full test run was at $last, more than $full_every versions before $1"
  fi
  [ "$require_full" = 1 ] && die "$msg. Run npm run test:full first."
  echo "ship: warning: $msg. Run npm run test:full soon." >&2
}

# 1. Lock: one ship at a time. A lock whose pid is gone is stale.
own_lock=0
backup=''
installed=0
notes=''
entry=''
cleanup() {
  local code=$?
  set +e
  rm -f ${notes:+"$notes"} ${entry:+"$entry"}
  if [ "$code" != 0 ] && [ -n "$backup" ] && [ "$installed" = 0 ] && [ -d "$backup" ]; then
    say "putting the old app back from $backup"
    if running; then osascript -e "tell application \"$APP\" to quit" >/dev/null 2>&1 || true; wait_for 20 quit_done || true; fi
    [ -e "$APP" ] && trash "$APP"
    mv "$backup" "$APP" && open "$APP" || echo "ship: could not restore $APP; the old app is at $backup" >&2
  fi
  if [ "$own_lock" = 1 ]; then rm -f "$LOCK/pid"; rmdir "$LOCK" 2>/dev/null || true; fi
}
trap cleanup EXIT
if [ "$dry" = 1 ]; then
  say "would take the lock $LOCK (waits up to 15 minutes)"
else
  waited=0
  until mkdir "$LOCK" 2>/dev/null; do
    pid=$(cat "$LOCK/pid" 2>/dev/null || true)
    if [ -n "$pid" ] && ! ps -p "$pid" >/dev/null; then
      say "clearing a stale lock from pid $pid"
      rm -f "$LOCK/pid"; rmdir "$LOCK" 2>/dev/null || true
      continue
    fi
    [ "$waited" = 0 ] && say "another ship (pid ${pid:-?}) holds $LOCK; waiting"
    waited=$((waited + 5))
    [ "$waited" -gt 900 ] && die "gave up after 15 minutes waiting for $LOCK (pid ${pid:-?})"
    sleep 5
  done
  own_lock=1
  echo $$ >"$LOCK/pid"
fi

# 2. Check: clean main. Changes under docs/ (design drafts, edited in place) don't go into the build, so they're allowed.
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "ships are made only from main; this is $(git rev-parse --abbrev-ref HEAD)."
dirty=$(git status --porcelain -- . ':(exclude)docs/')
[ -z "$dirty" ] || die "the working tree has uncommitted changes. Commit or stash them first:
$dirty"

# The changelog entry for version $1 from the commits in the range $2: feat is Added, perf and refactor are Changed,
# fix is Fixed; docs only when there's nothing else. chore, test, merges and anything not type(scope): text are left out.
changelog_entry() {
  git log --reverse --no-merges --format=%s "$2" | awk -v version="$1" -v date="$(date +%F)" '
    tolower($0) ~ /brand/ || !match($0, /^[a-z]+(\([^)]*\))?!?: /) { next }
    {
      head = substr($0, 1, RLENGTH - 2); text = substr($0, RLENGTH + 1)
      type = head; sub(/[(!].*/, "", type)
      scope = ""; if (match(head, /\(.*\)/)) scope = substr(head, RSTART + 1, RLENGTH - 2)
      sec = type == "feat" ? "Added" : type == "fix" ? "Fixed" : type == "perf" || type == "refactor" ? "Changed" : type == "docs" ? "Docs" : ""
      if (sec != "") items[sec] = items[sec] "- " (scope == "" ? "" : "**" scope ":** ") toupper(substr(text, 1, 1)) substr(text, 2) "\n"
    }
    END {
      printf "## [%s] - %s\n", version, date
      if ((items["Added"] items["Changed"] items["Fixed"]) == "") items["Changed"] = items["Docs"]
      if ((items["Added"] items["Changed"] items["Fixed"]) == "") { printf "\nMaintenance only: no changes to the app.\n"; exit }
      split("Added Changed Fixed", order, " ")
      for (i = 1; i <= 3; i++) if (items[order[i]] != "") printf "\n### %s\n\n%s", order[i], items[order[i]]
    }'
}
# Puts the entry in file $1 above the newest one in CHANGELOG.md, making the file if there's none.
add_to_changelog() {
  [ -f CHANGELOG.md ] || printf '%s\n' '# Changelog' '' 'All notable changes to Switchboard. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).' >CHANGELOG.md
  awk -v f="$1" '
    function entry(l) { while ((getline l < f) > 0) print l; done = 1 }
    !done && /^## \[/ { entry(); print "" }
    { print }
    END { if (!done) { print ""; entry() } }' CHANGELOG.md >CHANGELOG.md.new
  mv CHANGELOG.md.new CHANGELOG.md
}
# The CHANGELOG.md entry for version $1, without its heading.
changelog_of() { awk -v h="## [$1]" 'index($0, h) == 1 { on = 1; next } on && /^## \[/ { exit } on' CHANGELOG.md 2>/dev/null || true; }

IFS=. read -r cur_major cur_minor _ <<<"$(node -p "require('./package.json').version")"
full_gate_check "$cur_major.$((cur_minor + bump)).0"

# 3. Refresh the bundled settings schema in a commit of its own (only when it changed), so the version commit carries
#    only the version and the changelog. Homebrew Node's outbound TCP sometimes fails here (EBADF), so a failed fetch
#    retries once on Electron's own Node; when both fail, the bundled copy ships.
version=$(node -p "require('./package.json').version")
if [ "$bump" = 1 ]; then
  if run node scripts/refresh-schema.mjs || run env ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/refresh-schema.mjs; then
    if [ "$dry" = 1 ]; then say "would commit resources/schemas if the refresh changed it"
    elif [ -n "$(git status --porcelain -- resources/schemas)" ]; then
      git add resources/schemas
      git commit -q -m "chore: refresh the bundled Claude Code settings schema" -- resources/schemas
    fi
  else
    echo "ship: warning: couldn't refresh the settings schema; shipping the bundled copy" >&2
  fi
fi

# 4. Bump the minor version: one commit with package.json, package-lock.json and the CHANGELOG.md entry for the commits
#    since the last v* tag, then an annotated v<version> tag on it. The commit names its paths, so anything else staged
#    (docs/) stays out.
if [ "$bump" = 1 ]; then
  since=$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)
  IFS=. read -r major minor _ <<<"$version"
  version="$major.$((minor + 1)).0"
  entry=$(mktemp -t switchboard-entry)
  changelog_entry "$version" "${since:+$since..}HEAD" >"$entry"
  if [ "$dry" = 1 ]; then
    say "would add this to CHANGELOG.md (the commits since ${since:-the first commit}):"
    cat "$entry"
  else
    add_to_changelog "$entry"
  fi
  run npm version minor --no-git-tag-version
  run git add package.json package-lock.json CHANGELOG.md
  run git commit -q -m "chore: version $version" -- package.json package-lock.json CHANGELOG.md
  run git tag -a "v$version" -m "Switchboard $version"
elif ! git rev-parse -q --verify "refs/tags/v$version" >/dev/null; then
  # An untagged current version (a ship that stopped before its tag): tag its version commit, or HEAD if there's none.
  at=$(git log --first-parent -1 --format=%h --grep="^chore: version $version\$" HEAD)
  run git tag -a "v$version" -m "Switchboard $version" ${at:+"$at"}
fi
sha=$(git rev-parse --short HEAD)
dmg="dist/Switchboard-$version-arm64.dmg"
zip="dist/Switchboard-$version-arm64.zip"

# The release: push main and the tag, then create the GitHub release from the DMG and the zip, unless it exists. The
# notes are the version's CHANGELOG.md entry and how to install. A failure leaves the install standing and says how to
# retry without a new version.
publish() {
  local retry="once GitHub is reachable, publish it with: npm run ship -- --release-only"
  run "${PUSH[@]}" main "v$version" || die "pushing main and v$version failed; $retry"
  if [ "$dry" = 0 ] && "${GH[@]}" release view "v$version" -R "$SLUG" >/dev/null 2>&1; then
    say "the release v$version already exists; leaving it as it is"
    return
  fi
  notes=$(mktemp -t switchboard-notes)
  # A dry run wrote no CHANGELOG.md, so its notes take the entry it would have written.
  { if [ -n "$entry" ] && [ "$dry" = 1 ]; then tail -n +2 "$entry"; else changelog_of "$version"; fi; cat <<EOF

## Install

Download Switchboard-$version-arm64.dmg below (Apple silicon Macs), open it and drag Switchboard to Applications.

Switchboard isn't signed by Apple yet, so macOS blocks the first open. Open it once, then go to System Settings → Privacy & Security and click Open Anyway (or right-click the app in Applications and choose Open). You do this once.

Once installed, Switchboard updates itself from these releases. It needs access to this repo and the GitHub CLI signed in (\`gh auth login\`).
EOF
  } >"$notes"
  run "${GH[@]}" release create "v$version" "$dmg" "$zip" -R "$SLUG" --title "Switchboard $version" --notes-file "$notes" --latest ||
    die "creating the release v$version failed; $retry"
  if [ "$dry" = 1 ]; then echo "--- release notes ---"; cat "$notes"; fi
}

if [ "$release_only" = 1 ]; then
  for f in "$dmg" "$zip"; do
    [ -f "$f" ] || die "$f isn't there to release. Build and release this version with: npm run ship -- --no-bump"
  done
  say "releasing $version ($sha) from $dmg and $zip"
  publish
  echo "Released Switchboard $version ($sha)"
  exit 0
fi
say "shipping $version"

# 5. Build the app, the DMG and the zip (electron-builder makes the app in dist/mac-arm64 on the way).
if [ -n "${SWITCHBOARD_SIGN_IDENTITY:-}" ] && [ -n "${SWITCHBOARD_NOTARY_PROFILE:-}" ]; then
  # electron-builder signs with the identity (it wants the name without its prefix), then notarizes and staples.
  package=(env APPLE_KEYCHAIN_PROFILE="$SWITCHBOARD_NOTARY_PROFILE" npx electron-builder --mac dmg zip --arm64
    "-c.mac.identity=${SWITCHBOARD_SIGN_IDENTITY#Developer ID Application: }" -c.mac.notarize=true)
else
  package=(npx electron-builder --mac dmg zip --arm64 -c.mac.notarize=false)
fi
if [ "$dry" = 0 ]; then
  { npm run build && "${package[@]}"; } || die "the build failed$([ "$bump" = 1 ] && echo "; the version commit and its tag stay, so re-run with: npm run ship -- --no-bump")"
  [ "$(plist CFBundleShortVersionString "$BUILT")" = "$version" ] || die "$BUILT is version $(plist CFBundleShortVersionString "$BUILT"), not $version"
  [ "$(plist CFBundleIdentifier "$BUILT")" = com.switchboard.app ] || die "$BUILT has bundle id $(plist CFBundleIdentifier "$BUILT"), not com.switchboard.app"
  for f in "$dmg" "$zip"; do [ -f "$f" ] || die "the build made no $f"; done
else
  show npm run build
  show "${package[@]}"
  say "would check $BUILT is version $version and com.switchboard.app"
fi

# 6. Quit the installed app (gracefully, never kill; a dev `Electron .` isn't matched).
if [ "$dry" = 1 ]; then
  show osascript -e "tell application \"$APP\" to quit"
  say "would wait up to 20 s for it to quit"
elif running; then
  say "quitting $APP"
  osascript -e "tell application \"$APP\" to quit" >/dev/null || true
  wait_for 20 quit_done ||
    die "$APP didn't quit within 20 s. Quit it yourself and run npm run ship -- --no-bump; the new build is in $BUILT."
fi

# 7. Back up the old app, keep the newest $KEEP backups, install the new one.
run mkdir -p "$BACKUPS"
# Older backups were left in /Applications as "Switchboard (backup <date> <time>).app"; tidy them in.
for old in /Applications/Switchboard\ \(backup\ *\).app; do
  [ -d "$old" ] || continue
  stamp=${old##*backup }; stamp=${stamp%).app}
  run mv "$old" "$BACKUPS/Switchboard $(plist CFBundleShortVersionString "$old") $stamp.app"
done
if [ -d "$APP" ] || [ "$dry" = 1 ]; then
  dest="$BACKUPS/Switchboard $( [ -d "$APP" ] && plist CFBundleShortVersionString "$APP" || echo '<old>') $(date '+%Y-%m-%d %H%M').app"
  [ -e "$dest" ] && dest="${dest%.app}$(date +%S).app"
  run mv "$APP" "$dest"
  [ "$dry" = 0 ] && backup=$dest
fi
# Names are "Switchboard <version> <date> <time>.app": newest first by date and time, all but $KEEP to the Trash.
if [ -d "$BACKUPS" ]; then
  ls "$BACKUPS" | grep '\.app$' | sort -r -t' ' -k3,3 -k4,4 | tail -n "+$((KEEP + 1))" | while IFS= read -r b; do
    trash "$BACKUPS/$b"
  done || true
fi
run ditto "$BUILT" "$APP"
run xattr -dr com.apple.quarantine "$APP"

# 8. Reopen and confirm the new version is the one running.
run open "$APP"
on_new() {
  local asn
  for asn in $(lsappinfo find bundleid=com.switchboard.app); do
    lsappinfo info -only bundlepath,version "$asn" | tr '\n' ' ' |
      grep -q "\"LSBundlePath\"=\"$APP\".*\"CFBundleVersion\"=\"$version\"" && return 0
  done
  return 1
}
if [ "$dry" = 1 ]; then
  say "would check with lsappinfo that $APP $version is running (up to 20 s)"
else
  wait_for 20 on_new || die "$APP $version didn't start within 20 s"
fi
installed=1

# 9. The Claude Code hook runs from inside the bundle: check the file it names is still there.
if [ -f "$HOME/.claude/settings.json" ]; then
  grep -oE "$APP/[^\" ]*switchboard-hook\.js" "$HOME/.claude/settings.json" | sort -u | while IFS= read -r hook; do
    if [ "$dry" = 1 ]; then say "would check the hook $hook exists"
    elif [ ! -f "$hook" ]; then echo "ship: warning: ~/.claude/settings.json runs $hook, which the new build doesn't have" >&2
    fi
  done || true
fi

echo "Installed Switchboard $version ($sha) in /Applications; backup: ${backup:-none}"

# 10. Release it.
publish
echo "Shipped Switchboard $version ($sha): installed and released"
