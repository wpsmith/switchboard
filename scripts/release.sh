#!/usr/bin/env bash
# Makes a Switchboard release (spec 6.12): npm run release [patch|minor|major] [-- --dry-run]
# Tests, refreshes the bundled schema, bumps the version (a commit and a v<version> tag), builds the DMG and the zip the updater uses,
# pushes main and the tag, and creates the GitHub release. --dry-run prints each command instead of running it.
# Signs and notarizes only when SWITCHBOARD_SIGN_IDENTITY and SWITCHBOARD_NOTARY_PROFILE are both set.
set -euo pipefail

bump=patch
dry=0
for a in "$@"; do
  case "$a" in
    patch | minor | major) bump=$a ;;
    --dry-run) dry=1 ;;
    *) echo "usage: npm run release [patch|minor|major] [-- --dry-run]" >&2; exit 2 ;;
  esac
done

# `npm run release --dry-run` (no `--`) gives the flag to npm, which passes it on only as npm_config_dry_run.
[ "${npm_config_dry_run:-}" = true ] && dry=1

cd "$(dirname "$0")/.."

# Prints a command the way a shell would read it back.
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

if [ -n "$(git status --porcelain)" ]; then
  echo "release: the working tree has uncommitted changes. Commit or stash them first." >&2
  exit 1
fi
if [ "$(git rev-parse --abbrev-ref HEAD)" != main ]; then
  echo "release: releases are made only from main." >&2
  exit 1
fi

current=$(node -p "require('./package.json').version")
IFS=. read -r major minor patch <<<"$current"
case "$bump" in
  major) version="$((major + 1)).0.0" ;;
  minor) version="$major.$((minor + 1)).0" ;;
  patch) version="$major.$minor.$((patch + 1))" ;;
esac
dmg="dist/Switchboard-$version-arm64.dmg"
zip="dist/Switchboard-$version-arm64.zip"

notes=$(mktemp -t switchboard-notes)
trap 'rm -f "$notes"' EXIT
cat >"$notes" <<EOF
Switchboard $version

**First install:** open Switchboard-$version-arm64.dmg and drag Switchboard to Applications.

**First open:** Switchboard isn't signed by Apple yet, so macOS blocks the first open. Open it once, then go to System Settings → Privacy & Security and click Open Anyway (or right-click the app in Applications and choose Open).

**Updates:** once installed, Switchboard updates itself. It needs access to this repo and the GitHub CLI signed in (\`gh auth login\`).
EOF

run npm run typecheck
run npm test
# The bundled schema, refreshed and staged so the version commit carries it when it changed. Homebrew Node's outbound
# TCP sometimes fails here (EBADF), so a failed fetch retries once on Electron's own Node.
run node scripts/refresh-schema.mjs || run env ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/refresh-schema.mjs
run git add resources/schemas
# --force only because of that staged change. The tree was checked clean above; check again that nothing but the
# schema changed since (the tests or the build tools writing into the tree), since --force would no longer refuse it.
if [ -n "$(git status --porcelain -- . ':!resources/schemas')" ]; then
  echo "release: files other than resources/schemas changed during the release. Look at git status." >&2
  exit 1
fi
run npm version "$bump" -m 'chore(release): %s' --force
run npm run build
if [ -n "${SWITCHBOARD_SIGN_IDENTITY:-}" ] && [ -n "${SWITCHBOARD_NOTARY_PROFILE:-}" ]; then
  # electron-builder signs with the identity (it wants the name without its prefix), then notarizes and staples.
  run env APPLE_KEYCHAIN_PROFILE="$SWITCHBOARD_NOTARY_PROFILE" electron-builder --mac dmg zip --arm64 \
    "-c.mac.identity=${SWITCHBOARD_SIGN_IDENTITY#Developer ID Application: }" -c.mac.notarize=true
else
  run electron-builder --mac dmg zip --arm64 -c.mac.notarize=false
fi
run git push --atomic origin main "v$version"
run gh release create "v$version" "$dmg" "$zip" --title "Switchboard $version" --notes-file "$notes"

if [ "$dry" = 1 ]; then
  echo "--- release notes ---"
  cat "$notes"
fi
