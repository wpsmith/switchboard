#!/usr/bin/env bash
# Ships a local build after each merge into main: npm run ship [-- --dry-run] [-- --no-bump]
# Bumps the minor version (a plain commit, no tag: `npm run release` owns v* tags), builds the unsigned app,
# quits the installed one, backs it up, installs the new one in /Applications and reopens it.
# --dry-run prints each step instead of running it. --no-bump ships the current version.
set -euo pipefail

dry=0
bump=1
for a in "$@"; do
  case "$a" in
    --dry-run) dry=1 ;;
    --no-bump) bump=0 ;;
    *) echo "usage: npm run ship [-- --dry-run] [-- --no-bump]" >&2; exit 2 ;;
  esac
done
# `npm run ship --dry-run` (no `--`) gives the flag to npm, which passes it on only as npm_config_dry_run.
[ "${npm_config_dry_run:-}" = true ] && dry=1

cd "$(dirname "$0")/.."

APP=/Applications/Switchboard.app
BIN="$APP/Contents/MacOS/Switchboard"
BUILT=dist/mac-arm64/Switchboard.app
BACKUPS="$HOME/Library/Application Support/Switchboard/app-backups"
LOCK=/tmp/switchboard-ship.lock
KEEP=3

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

# 1. Lock: one ship at a time. A lock whose pid is gone is stale.
own_lock=0
backup=''
installed=0
cleanup() {
  local code=$?
  set +e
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

# 3. Bump the minor version: a commit, no tag. The commit names its paths, so anything else staged (docs/) stays out.
version=$(node -p "require('./package.json').version")
if [ "$bump" = 1 ]; then
  IFS=. read -r major minor _ <<<"$version"
  version="$major.$((minor + 1)).0"
  run npm version minor --no-git-tag-version
  run git add package.json package-lock.json
  run git commit -q -m "chore: version $version" -- package.json package-lock.json
fi
sha=$(git rev-parse --short HEAD)
say "shipping $version"

# 4. Build and package.
if [ "$dry" = 0 ]; then
  { npm run build && npx electron-builder --mac dir; } || die "the build failed$([ "$bump" = 1 ] && echo "; the version commit stays, so re-run with: npm run ship -- --no-bump")"
  [ "$(plist CFBundleShortVersionString "$BUILT")" = "$version" ] || die "$BUILT is version $(plist CFBundleShortVersionString "$BUILT"), not $version"
  [ "$(plist CFBundleIdentifier "$BUILT")" = com.switchboard.app ] || die "$BUILT has bundle id $(plist CFBundleIdentifier "$BUILT"), not com.switchboard.app"
else
  show npm run build
  show npx electron-builder --mac dir
  say "would check $BUILT is version $version and com.switchboard.app"
fi

# 5. Quit the installed app (gracefully, never kill; a dev `Electron .` isn't matched).
if [ "$dry" = 1 ]; then
  show osascript -e "tell application \"$APP\" to quit"
  say "would wait up to 20 s for it to quit"
elif running; then
  say "quitting $APP"
  osascript -e "tell application \"$APP\" to quit" >/dev/null || true
  wait_for 20 quit_done ||
    die "$APP didn't quit within 20 s. Quit it yourself and run npm run ship -- --no-bump; the new build is in $BUILT."
fi

# 6. Back up the old app, keep the newest $KEEP backups, install the new one.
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

# 7. Reopen and confirm the new version is the one running.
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

# 8. The Claude Code hook runs from inside the bundle: check the file it names is still there.
if [ -f "$HOME/.claude/settings.json" ]; then
  grep -oE "$APP/[^\" ]*switchboard-hook\.js" "$HOME/.claude/settings.json" | sort -u | while IFS= read -r hook; do
    if [ "$dry" = 1 ]; then say "would check the hook $hook exists"
    elif [ ! -f "$hook" ]; then echo "ship: warning: ~/.claude/settings.json runs $hook, which the new build doesn't have" >&2
    fi
  done || true
fi

echo "Shipped Switchboard $version ($sha) to /Applications; backup: ${backup:-none}"
