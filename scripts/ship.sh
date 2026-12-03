#!/usr/bin/env bash
# Ships and releases a build after each merge into main: npm run ship [-- --dry-run] [-- --no-bump] [-- --release-only [<version>]]
# (`npm run release` is the same command.) Refreshes the bundled settings schema, bumps the minor version in a commit
# that also adds its CHANGELOG.md entry, tags it v<version>, builds the app for Apple silicon (arm64) and for Intel (x64),
# each with a DMG and the zip the updater uses,
# quits the installed app, backs it up, installs the new one in /Applications and reopens it, then pushes main and the
# tag and starts the GitHub release upload in the background (log: ~/Library/Logs/Switchboard/release-<version>.log),
# so the caller can release the main lock as soon as ship returns. Signs and notarizes only when
# SWITCHBOARD_SIGN_IDENTITY and SWITCHBOARD_NOTARY_PROFILE are both set.
# --dry-run prints each step instead of running it. --no-bump ships the current version (tagging it if it has no tag).
# --release-only pushes and releases a version (the current one by default) from the DMG and zip already in dist/,
# building nothing. (--upload <version> is the background upload itself; ship starts it.)
# Refuses to ship when the last full test run (npm run test:full) is more than 5 versions back; --require-full-every N
# changes the 5.
set -euo pipefail

usage() { echo "usage: npm run ship [-- --dry-run] [-- --no-bump] [-- --release-only [<version>]] [-- --release-pending] [-- --require-full-every N]" >&2; exit 2; }
dry=0
bump=1
release_only=0
upload=0
pending=0
release_ver=''
full_every=5
next=''
for a in "$@"; do
  if [ "$next" = every ]; then full_every=$a; next=''; continue; fi
  case "$a" in
    --dry-run) dry=1 ;;
    --no-bump) bump=0 ;;
    --release-only) bump=0; release_only=1 ;;
    --upload) upload=1 ;;
    --release-pending) bump=0; pending=1 ;;
    [0-9]*.[0-9]*.[0-9]*) { [ "$release_only$upload" != 00 ] && [ -z "$release_ver" ]; } || usage; release_ver=$a ;;
    --require-full-every) next=every ;;
    --require-full-every=*) full_every=${a#*=} ;;
    *) usage ;;
  esac
done
[ "$upload" = 0 ] || [ -n "$release_ver" ] || usage
case "$next$full_every" in every* | '' | *[!0-9]*) echo "ship: --require-full-every needs a number" >&2; exit 2 ;; esac
# `npm run ship --dry-run` (no `--`) gives the flag to npm, which passes it on only as npm_config_dry_run.
[ "${npm_config_dry_run:-}" = true ] && dry=1

cd "$(dirname "$0")/.."

APP=/Applications/Switchboard.app
BIN="$APP/Contents/MacOS/Switchboard"
BUILT=dist/mac-arm64/Switchboard.app # the arm64 build, the one installed on this Mac
# The Intel build. node_modules has only this Mac's Electron (arm64), so it takes Electron's own x64 release zip.
BUILT_X64=dist/mac/Switchboard.app
EV=$(node -p 'require("./node_modules/electron/package.json").version' 2>/dev/null || echo '<electron version>')
EZIP="$HOME/Library/Caches/electron-builder/electron/electron-v$EV-darwin-x64.zip"
BACKUPS="$HOME/Library/Application Support/Switchboard/app-backups"
LOCK=${SWITCHBOARD_SHIP_LOCK:-/tmp/switchboard-ship.lock}
LOGS="$HOME/Library/Logs/Switchboard"
KEEP=3

say() { echo "ship: $*"; }
die() { echo "ship: $*" >&2; exit 1; }
# owner/repo from package.json's repository url, the same place the app's updater reads it.
SLUG=$(node -p 'require("./package.json").repository.url.match(/github\.com[/:](.+?)(\.git)?$/)[1]' 2>/dev/null) ||
  die "package.json needs a GitHub repository url"
# This Mac's ssh key isn't loaded and the GITHUB_TOKEN in the environment can't write, so git and gh use gh's own login.
PUSH=(env -u GITHUB_TOKEN git -c http.postBuffer=524288000 -c credential.helper= -c 'credential.helper=!env -u GITHUB_TOKEN gh auth git-credential' push -q "https://github.com/$SLUG.git")
GH=(env -u GITHUB_TOKEN gh)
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

# The CHANGELOG.md entry for version $1, without its heading.
changelog_of() { awk -v h="## [$1]" 'index($0, h) == 1 { on = 1; next } on && /^## \[/ { exit } on' CHANGELOG.md 2>/dev/null || true; }
# The release notes for version $1: its changelog entry (or the file $2, for a dry run that wrote none) and how to install.
notes_for() {
  if [ -n "${2:-}" ]; then tail -n +2 "$2"; else changelog_of "$1"; fi
  cat <<EOF

## Install

Download the DMG for your Mac below, open it and drag Switchboard to Applications:
- Switchboard-$1-arm64.dmg: a Mac with Apple silicon (M1 or newer)
$(intel "$1" && echo "- Switchboard-$1-x64.dmg: an Intel Mac")

Switchboard isn't signed by Apple yet, so macOS blocks the first open. Open it once, then go to System Settings → Privacy & Security and click Open Anyway (or right-click the app in Applications and choose Open). You do this once.

Once installed, Switchboard updates itself from these releases. It needs access to this repo and the GitHub CLI signed in (\`gh auth login\`).
EOF
}
# Whether version $1's DMG and zip are in dist/. The arm64 pair is the one every copy from 0.1 on updates from.
built() { [ -f "dist/Switchboard-$1-arm64.dmg" ] && [ -f "dist/Switchboard-$1-arm64.zip" ]; }
# Whether version $1 has an Intel build: this ship builds one, and one built before is in dist/ (versions from before the Intel build have none).
building=0
intel() { [ "$building" = 1 ] || { [ -f "dist/Switchboard-$1-x64.dmg" ] && [ -f "dist/Switchboard-$1-x64.zip" ]; }; }
# Version $1's release files: the arm64 DMG and zip, then the x64 ones when it has them.
release_files() {
  echo "dist/Switchboard-$1-arm64.dmg" "dist/Switchboard-$1-arm64.zip"
  if intel "$1"; then echo "dist/Switchboard-$1-x64.dmg" "dist/Switchboard-$1-x64.zip"; fi
}
# How to get version $1's DMG and zip back into dist/: the current version is rebuilt by ship; an older one is built
# from its tag in a worktree and copied in.
rebuild_hint() {
  if [ "$1" = "$(node -p "require('./package.json').version")" ]; then
    echo "build and release it with: npm run ship -- --no-bump"
  else
    echo "rebuild it from its tag, then run npm run ship -- --release-only $1:
  git worktree add /tmp/switchboard-v$1 v$1 && (cd /tmp/switchboard-v$1 && ln -s '$PWD/node_modules' node_modules && npm run build && npx electron-builder --mac dmg zip --arm64 -c.mac.notarize=false && npx electron-builder --mac dmg zip --x64 '-c.electronDist=$EZIP' -c.mac.notarize=false && cp dist/Switchboard-$1-*.dmg dist/Switchboard-$1-*.zip '$PWD/dist/')
  (Versions from before the Intel build shipped only arm64: leave out the --x64 build for those.)"
  fi
}

# The pid of a live upload of version $1, if there is one. Each upload holds $LOGS/release-<version>.lock.
uploading() {
  local pid
  pid=$(cat "$LOGS/release-$1.lock/pid" 2>/dev/null || true)
  [ -n "$pid" ] && ps -p "$pid" >/dev/null && echo "$pid"
}

# The background upload (--upload <version>), started by a ship after its push. One per version (its own lock), and
# one at a time across versions: this Mac's uplink is slow, and uploads side by side time out, so each waits its turn
# in the queue ($LOGS/upload.lock) for as long as the one ahead of it is alive. It makes a draft release, uploads the
# DMG and the zip one at a time, then publishes it and marks the highest published release latest (uploads can finish
# out of order). Every step retries with growing pauses, and a draft left by a failed upload is picked up where it
# stopped. ponytail: it reads the DMG and zip from dist/, which a later ship's build leaves alone (other names); stage
# copies if electron-builder ever starts clearing dist/.
if [ "$upload" = 1 ]; then
  v=$release_ver
  retry="retry with: npm run ship -- --release-only $v"
  notes="$LOGS/release-$v.notes.md"
  tries=${SWITCHBOARD_UPLOAD_TRIES:-5}
  pause=${SWITCHBOARD_UPLOAD_PAUSE:-60}
  mkdir -p "$LOGS"
  if ! mkdir "$LOGS/release-$v.lock" 2>/dev/null; then
    pid=$(uploading "$v") && die "another upload of $v (pid $pid) is running; see $LOGS/release-$v.log"
    rm -f "$LOGS/release-$v.lock/pid"; rmdir "$LOGS/release-$v.lock" 2>/dev/null || true # a stale lock
    mkdir "$LOGS/release-$v.lock" 2>/dev/null || die "another upload of $v just started; see $LOGS/release-$v.log"
  fi
  echo $$ >"$LOGS/release-$v.lock/pid"
  queued=0
  trap 'rm -f "$LOGS/release-$v.lock/pid" "$LOGS/upload-queue/$v"; rmdir "$LOGS/release-$v.lock" 2>/dev/null
    [ "$queued" = 1 ] && { rm -f "$LOGS/upload.lock/pid" "$LOGS/upload.lock/version"; rmdir "$LOGS/upload.lock" 2>/dev/null; }; true' EXIT
  # The newest waiting version goes first, so the updater gets the current build soonest; older ones fill in after.
  # Each waiter is a file in $LOGS/upload-queue named for its version, holding its pid.
  mkdir -p "$LOGS/upload-queue"
  # The newest version waiting with a live pid; stale entries are removed.
  first_in_line() {
    local f
    for f in "$LOGS"/upload-queue/*; do
      [ -f "$f" ] || continue
      ps -p "$(cat "$f" 2>/dev/null || echo 0)" >/dev/null 2>&1 || rm -f "$f"
    done
    ls "$LOGS/upload-queue" | sort -V | tail -n 1
  }
  # Waits for this upload's turn, then holds the queue.
  join_queue() {
    local said='' pid ahead newer
    echo $$ >"$LOGS/upload-queue/$v"
    until [ "$(first_in_line)" = "$v" ] && mkdir "$LOGS/upload.lock" 2>/dev/null; do
      pid=$(cat "$LOGS/upload.lock/pid" 2>/dev/null || true)
      if [ -n "$pid" ] && ! ps -p "$pid" >/dev/null; then # its upload died: a stale lock
        rm -f "$LOGS/upload.lock/pid" "$LOGS/upload.lock/version"; rmdir "$LOGS/upload.lock" 2>/dev/null || true
        continue
      fi
      ahead=$(cat "$LOGS/upload.lock/version" 2>/dev/null || true)
      newer=$(first_in_line)
      [ "$newer" = "$v" ] || ahead="${ahead:+$ahead, then }v$newer (newer)"
      if [ "$ahead" != "$said" ]; then said=$ahead; say "$(date '+%F %T') queued behind ${ahead:-another upload}"; fi
      sleep "${SWITCHBOARD_QUEUE_POLL:-5}"
    done
    rm -f "$LOGS/upload-queue/$v"
    echo $$ >"$LOGS/upload.lock/pid"
    echo "v$v" >"$LOGS/upload.lock/version"
    queued=1
    say "$(date '+%F %T') uploading v$v"
  }
  # Gives the queue up, so others (a newer version first) go while this one waits to try again.
  leave_queue() {
    rm -f "$LOGS/upload.lock/pid" "$LOGS/upload.lock/version"; rmdir "$LOGS/upload.lock" 2>/dev/null || true
    queued=0
  }
  join_queue

  # Runs the command, and again up to $tries times in all, pausing $pause s, then 4, 9, 16 times that, between tries.
  again() {
    local n=1
    until "$@"; do
      [ "$n" -ge "$tries" ] && return 1
      # The pause is spent out of the queue: the next upload goes meanwhile, and this one queues again after it.
      leave_queue
      say "$(date '+%F %T') try $n of $tries failed; trying again in $((pause * n * n)) s, out of the queue meanwhile"
      sleep $((pause * n * n))
      join_queue
      n=$((n + 1))
    done
  }
  # Sets $draft to true or false for the release, making a draft when there's none. A gh error other than "not found"
  # (the network) fails, so it's tried again.
  draft=''
  find_or_draft() {
    local out err=$LOGS/release-$v.gh-error
    if out=$("${GH[@]}" release view "v$v" -R "$SLUG" --json isDraft -q .isDraft 2>"$err"); then draft=$out; return 0; fi
    grep -qi 'release not found' "$err" || { cat "$err" >&2; return 1; }
    "${GH[@]}" release create "v$v" -R "$SLUG" --draft --verify-tag --title "Switchboard $v" --notes-file "$notes" >/dev/null &&
      draft=true
  }
  # Uploads file $1 to the draft unless it's there already, fully uploaded and the same size. A partial one (a failed
  # upload leaves it, and GitHub answers 400 to a new upload of the same name) is deleted first.
  put() {
    local name size assets
    name=$(basename "$1"); size=$(stat -f %z "$1")
    assets=$("${GH[@]}" release view "v$v" -R "$SLUG" --json assets -q '.assets[] | "\(.name) \(.state) \(.size)"') || return 1
    grep -qx "$name uploaded $size" <<<"$assets" && return 0
    if grep -q "^$name " <<<"$assets"; then
      say "deleting the partial $name"
      "${GH[@]}" release delete-asset "v$v" "$name" -R "$SLUG" --yes || return 1
    fi
    "${GH[@]}" release upload "v$v" "$1" -R "$SLUG" --clobber
  }
  publish_draft() { "${GH[@]}" release edit "v$v" -R "$SLUG" --draft=false --latest=false --notes-file "$notes" >/dev/null; }
  latest() {
    newest=$("${GH[@]}" release list -R "$SLUG" -L 100 --exclude-drafts --json tagName -q '.[].tagName' | sort -V | tail -n 1) &&
      "${GH[@]}" release edit "${newest:-v$v}" -R "$SLUG" --latest >/dev/null
  }

  built "$v" || die "v$v's DMG or zip isn't in dist/ any more; $(rebuild_hint "$v")"
  again find_or_draft || die "couldn't find or make the release v$v; $retry"
  if [ "$draft" = false ]; then
    say "the release v$v is already published; leaving it as it is"
  else
    for f in $(release_files "$v"); do
      again put "$f" || die "uploading $f failed; $retry"
    done
    again publish_draft || die "publishing the release v$v failed; $retry"
  fi
  again latest || die "couldn't mark the latest release; $retry"
  say "$(date '+%F %T') released v$v; latest is ${newest:-v$v}"
  exit 0
fi

# --release-pending: every v* tag without a published release (none, or a draft a failed upload left). Those whose DMG
# and zip are still in dist/ get their tags pushed and an upload each in the background; the queue runs them one at a
# time, newest first. The others are skipped with how to rebuild them.
if [ "$pending" = 1 ]; then
  published=$("${GH[@]}" release list -R "$SLUG" -L 1000 --exclude-drafts --json tagName -q '.[].tagName') ||
    die "couldn't list the releases; retry with: npm run ship -- --release-pending"
  todo=()
  for tag in $(git tag -l 'v[0-9]*' | sort -Vr); do
    grep -qx "$tag" <<<"$published" && continue
    v=${tag#v}
    if ! built "$v"; then say "skipping $tag ($(git rev-parse --short "$tag^{commit}")): its DMG or zip isn't in dist/; $(rebuild_hint "$v")"; continue; fi
    if pid=$(uploading "$v"); then say "skipping $tag: it's uploading now (pid $pid)"; continue; fi
    say "pending: $tag ($(git rev-parse --short "$tag^{commit}"))"
    todo+=("$v")
  done
  if [ "${#todo[@]}" = 0 ]; then say "nothing to release: every tag whose files are here has a published release"; exit 0; fi
  run "${PUSH[@]}" "${todo[@]/#/v}" || die "pushing the tags failed; retry with: npm run ship -- --release-pending"
  if [ "$dry" = 1 ]; then say "would upload ${todo[*]} in the background, one at a time, newest first"; exit 0; fi
  mkdir -p "$LOGS"
  for v in "${todo[@]}"; do notes_for "$v" >"$LOGS/release-$v.notes.md"; done
  for v in "${todo[@]}"; do
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' bash "$PWD/scripts/ship.sh" --upload "$v" </dev/null >>"$LOGS/release-$v.log" 2>&1 &
  done
  say "uploading ${todo[*]} in the background, one at a time, newest first; each logs to $LOGS/release-<version>.log"
  exit 0
fi

# The full test gate: npm run test:impact runs part of the suites per merge; a full run (npm run test:full, or an
# escalated test:impact) records "<version> <sha> <time>" in .superpowers/last-full-gate of the main checkout.
# Refuses when $1 is more than $full_every minor versions past that record, or there is none.
full_gate_check() {
  local file last at msg
  file="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.superpowers/last-full-gate"
  last=$(cut -d' ' -f1 "$file" 2>/dev/null || true)
  at=$(cut -d' ' -f2 "$file" 2>/dev/null || true)
  if [ -z "$last" ]; then
    msg="no full test run is recorded in $file"
  elif ! at=$(git rev-parse -q --verify "${at:-none}^{commit}") || ! git rev-list --first-parent HEAD | grep -x "$at" >/dev/null; then
    # The record lands in the main checkout whichever worktree ran; only a run on main's own line counts.
    msg="the recorded full test run ($last at ${at:-?}) is not on main's own history"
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
  die "$msg. Run npm run test:full first."
}

# 1. Lock: one ship at a time. A lock whose pid is gone is stale.
own_lock=0
backup=''
installed=0
notes=''
notes_kept=''
entry=''
buildlog=''
cleanup() {
  local code=$?
  set +e
  rm -f ${notes:+"$notes"} ${entry:+"$entry"} ${buildlog:+"$buildlog"}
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
# fix is Fixed; docs only when there's nothing else. chore, test, merges and anything not type(scope): text are left out,
# and so is any commit naming someone in personal-names.sha256, so the public notes never carry a real name.
changelog_entry() {
  git log --reverse --no-merges --format=%s "$2" | node scripts/personal-names.mjs --drop | awk -v version="$1" -v date="$(date +%F)" '
    !match($0, /^[a-z]+(\([^)]*\))?!?: /) { next }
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

IFS=. read -r cur_major cur_minor _ <<<"$(node -p "require('./package.json').version")"
[ "$release_only" = 1 ] || full_gate_check "$cur_major.$((cur_minor + bump)).0" # a release of a shipped version builds nothing

# 3. Refresh the bundled settings schema in a commit of its own (only when it changed), so the version commit carries
#    only the version and the changelog. Homebrew Node's outbound TCP sometimes fails here (EBADF), so a failed fetch
#    retries once on Electron's own Node; when both fail, the bundled copy ships.
version=$(node -p "require('./package.json').version")
[ -n "$release_ver" ] && version=$release_ver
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
# A release of an already-built version names its tag's commit, not HEAD's.
[ "$release_only" = 1 ] && sha=$(git rev-parse -q --short --verify "v$version^{commit}" 2>/dev/null || echo "$sha")
dmg="dist/Switchboard-$version-arm64.dmg"
zip="dist/Switchboard-$version-arm64.zip"

# The release: push main and the tag, write the notes (the version's CHANGELOG.md entry and how to install), then start
# the upload detached in its own session, so ship returns (and the caller can release the main lock) without waiting
# out a long upload. A failed push leaves the install standing and says how to retry without a new version.
publish() {
  local retry="once GitHub is reachable, publish it with: npm run ship -- --release-only $version"
  local log="$LOGS/release-$version.log" pid
  run "${PUSH[@]}" main "v$version" || die "pushing main and v$version failed; $retry"
  if [ "$dry" = 1 ]; then notes=$(mktemp -t switchboard-notes); else mkdir -p "$LOGS"; notes_kept="$LOGS/release-$version.notes.md"; fi
  # A dry run wrote no CHANGELOG.md, so its notes take the entry it would have written.
  if [ "$dry" = 1 ]; then notes_for "$version" "$entry"; else notes_for "$version"; fi >"${notes:-$notes_kept}"
  if [ "$dry" = 1 ]; then
    say "would upload in the background (log: $log):"
    show "${GH[@]}" release create "v$version" $(release_files "$version") -R "$SLUG" --title "Switchboard $version" --notes-file "$LOGS/release-$version.notes.md" --latest=false
    echo "--- release notes ---"; cat "$notes"
    return
  fi
  if pid=$(uploading "$version"); then say "an upload of v$version (pid $pid) is already running; see $log"; return; fi
  perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' bash "$PWD/scripts/ship.sh" --upload "$version" </dev/null >>"$log" 2>&1 &
  say "uploading the release in the background (pid $!); follow it with: tail -f '$log'"
}

if [ "$release_only" = 1 ]; then
  for f in "$dmg" "$zip"; do
    [ -f "$f" ] || die "$f isn't there to release; $(rebuild_hint "$version")"
  done
  pid=$(uploading "$version") && die "an upload of v$version (pid $pid) is already running; see $LOGS/release-$version.log"
  intel "$version" || say "no Intel (x64) DMG and zip for $version in dist/; releasing the arm64 ones only"
  say "releasing $version ($sha) from $(release_files "$version" | tr '\n' ' ')"
  publish
  echo "Pushed Switchboard $version ($sha); its release is uploading in the background"
  exit 0
fi
say "shipping $version"

# electron-builder downloads its 7zip and dmgbuild tools once, into its cache. Homebrew Node on this Mac can't connect
# out (EBADF), so when a build fails that way, print the curl commands that put the missing archives where it looks
# (it checks each one's sha256 before using it).
toolset_hint() {
  local cache="$HOME/Library/Caches/electron-builder" base=https://github.com/electron-userland/electron-builder-binaries/releases/download
  local zip7 dmgb dmgf f
  zip7=$(grep -o '7zip@[0-9.]*' node_modules/app-builder-lib/out/toolsets/7zip.js 2>/dev/null | head -n 1 || true)
  dmgb=$(grep -o 'dmg-builder@[0-9.]*' node_modules/dmg-builder/out/dmgUtil.js 2>/dev/null | head -n 1 || true)
  dmgf=$(grep -o 'dmgbuild-bundle-${arch}-[0-9a-f]*' node_modules/dmg-builder/out/dmgUtil.js 2>/dev/null | head -n 1 || true)
  [ -n "$dmgf" ] || dmgf='dmgbuild-bundle-${arch}-75c8a6c'
  echo "ship: electron-builder couldn't download its build tools (connect EBADF: Node here can't reach GitHub)." >&2
  echo "ship: put them in its cache with curl, then re-run with: npm run ship -- --no-bump" >&2
  for f in "${zip7:-7zip@1.0.0}/7zip-darwin-arm64.tar.gz" "${dmgb:-dmg-builder@1.2.5}/${dmgf/\$\{arch\}/arm64}.tar.gz"; do
    [ -f "$cache/$f" ] || echo "  curl -fsSL --create-dirs -o '$cache/$f' $base/$f" >&2
  done
}

# The x64 build's Electron zip, $EZIP: fetched with curl when it's missing (Node here can't connect out, EBADF) and,
# either way, checked against the SHASUMS256.txt of Electron's release before it's used.
electron_x64() {
  local base="https://github.com/electron/electron/releases/download/v$EV" name sum
  name=$(basename "$EZIP")
  sum=$(curl -fsSL --retry 3 "$base/SHASUMS256.txt" | awk -v f="*$name" '$2 == f { print $1 }') && [ -n "$sum" ] ||
    die "couldn't read Electron $EV's checksums from $base/SHASUMS256.txt"
  if [ "$(shasum -a 256 "$EZIP" 2>/dev/null | cut -d' ' -f1)" != "$sum" ]; then
    say "fetching $name"
    curl -fsSL --retry 3 --create-dirs -o "$EZIP.part" "$base/$name" || die "couldn't download $base/$name"
    [ "$(shasum -a 256 "$EZIP.part" | cut -d' ' -f1)" = "$sum" ] || { rm -f "$EZIP.part"; die "$name doesn't match Electron's checksum"; }
    mv "$EZIP.part" "$EZIP"
  fi
}

# 5. Build the app once (npm run build), then package it for each Mac, one arch after the other so the two don't load
#    this Mac at once: arm64 in dist/mac-arm64 and x64 in dist/mac, each with its DMG and zip.
building=1
if [ -n "${SWITCHBOARD_SIGN_IDENTITY:-}" ] && [ -n "${SWITCHBOARD_NOTARY_PROFILE:-}" ]; then
  # electron-builder signs with the identity (it wants the name without its prefix), then notarizes and staples.
  builder=(env APPLE_KEYCHAIN_PROFILE="$SWITCHBOARD_NOTARY_PROFILE" npx electron-builder)
  flags=("-c.mac.identity=${SWITCHBOARD_SIGN_IDENTITY#Developer ID Application: }" -c.mac.notarize=true)
else
  builder=(npx electron-builder)
  flags=(-c.mac.notarize=false)
fi
# Sets af to arch $1's electron-builder flags.
arch_flags() { if [ "$1" = x64 ]; then af=(--x64 "-c.electronDist=$EZIP"); else af=(--arm64); fi; }
# Packages arch $1 into app $2. Under load, hdiutil sometimes can't unmount the DMG's image as it finishes ("Resource
# busy": Spotlight or another process still has it). The app is built by then, so only the DMG (and the zip, if it isn't
# there) is made again, from that app, after detaching any image left mounted, up to twice.
package() {
  local arch=$1 app=$2 ok=0 try vol targets af
  arch_flags "$arch"
  "${builder[@]}" --mac dmg zip "${af[@]}" "${flags[@]}" 2>&1 | tee "$buildlog" && ok=1
  for try in 1 2; do
    { [ "$ok" = 0 ] && grep -q 'Resource busy' "$buildlog"; } || break
    say "the $arch DMG step failed (hdiutil: Resource busy); detaching any image left mounted and making the DMG again ($try of 2)"
    for vol in "${SWITCHBOARD_VOLUMES:-/Volumes}"/Switchboard*; do
      [ -d "$vol" ] || continue
      hdiutil detach "$vol" >/dev/null 2>&1 || hdiutil detach -force "$vol" >/dev/null 2>&1 || echo "ship: warning: couldn't detach $vol" >&2
    done
    sleep "${SWITCHBOARD_DMG_RETRY_WAIT:-15}"
    targets=(dmg)
    [ -f "dist/Switchboard-$version-$arch.zip" ] || targets=(dmg zip)
    "${builder[@]}" --mac "${targets[@]}" "${af[@]}" "${flags[@]}" --prepackaged "$app" 2>&1 | tee "$buildlog" && ok=1
  done
  [ "$ok" = 1 ] || {
    grep -q 'EBADF' "$buildlog" && toolset_hint
    die "the build failed ($arch)$([ "$bump" = 1 ] && echo "; the version commit and its tag stay, so re-run with: npm run ship -- --no-bump")"
  }
  [ "$(plist CFBundleShortVersionString "$app")" = "$version" ] || die "$app is version $(plist CFBundleShortVersionString "$app"), not $version"
  [ "$(plist CFBundleIdentifier "$app")" = com.switchboard.app ] || die "$app has bundle id $(plist CFBundleIdentifier "$app"), not com.switchboard.app"
  # The executable must be the arch the files are named for (an arm64 Electron in the x64 build would pass the rest).
  local want=$arch got
  [ "$arch" = x64 ] && want=x86_64
  got=$(lipo -archs "$app/Contents/MacOS/Switchboard" 2>/dev/null || true)
  [ "$got" = "$want" ] || die "$app runs on ${got:-nothing lipo can read}, not $want"
  for f in "dist/Switchboard-$version-$arch.dmg" "dist/Switchboard-$version-$arch.zip"; do [ -f "$f" ] || die "the build made no $f"; done
}
if [ "$dry" = 0 ]; then
  buildlog=$(mktemp -t switchboard-build)
  npm run build 2>&1 | tee "$buildlog" || die "the build failed$([ "$bump" = 1 ] && echo "; the version commit and its tag stay, so re-run with: npm run ship -- --no-bump")"
  package arm64 "$BUILT"
  electron_x64
  package x64 "$BUILT_X64"
else
  say "would check $EZIP against Electron $EV's SHASUMS256.txt, fetching it if it's missing or doesn't match"
  show npm run build
  for arch in arm64 x64; do
    arch_flags "$arch"
    show "${builder[@]}" --mac dmg zip "${af[@]}" "${flags[@]}"
  done
  say "would check $BUILT (arm64) and $BUILT_X64 (x86_64) are version $version and com.switchboard.app"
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
echo "Shipped Switchboard $version ($sha): installed and pushed; its release is uploading in the background"
