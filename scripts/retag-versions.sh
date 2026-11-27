#!/usr/bin/env bash
# After a rewrite of main's history: bash scripts/retag-versions.sh [--dry-run]
# Moves each v<version> tag to the rewritten "chore: version <version>" commit on main (0.1.0, which has none, to the
# commit before the 0.2.0 one), keeping its message, then force-pushes the moved tags. A GitHub release belongs to its
# tag's name, so the releases keep their names, notes and files. Tags already in place are left alone.
# --dry-run prints what it would move instead of moving it.
set -euo pipefail

dry=0
case "${1:-}" in
  '') ;;
  --dry-run) dry=1 ;;
  *) echo "usage: scripts/retag-versions.sh [--dry-run]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."

version_commit() { git log --first-parent -1 --format=%H --grep="^chore: version $1\$" main; }

moved=()
for tag in $(git tag -l 'v[0-9]*' --sort=version:refname); do
  v=${tag#v}
  at=$(version_commit "$v")
  if [ -z "$at" ] && [ "$v" = 0.1.0 ] && next=$(version_commit 0.2.0) && [ -n "$next" ]; then at=$(git rev-parse "$next^"); fi
  if [ -z "$at" ]; then echo "retag: no \"chore: version $v\" commit on main; leaving $tag" >&2; continue; fi
  [ "$(git rev-parse "$tag^{commit}")" = "$at" ] && continue
  echo "retag: $tag $(git rev-parse --short "$tag^{commit}") -> $(git rev-parse --short "$at")"
  if [ "$dry" = 0 ]; then
    git tag -f -a "$tag" -m "$(git tag -l --format='%(contents)' "$tag")" "$at" >/dev/null
  fi
  moved+=("+refs/tags/$tag:refs/tags/$tag")
done

if [ "${#moved[@]}" = 0 ]; then echo "retag: every tag is already on its version commit"; exit 0; fi
# This Mac's ssh key isn't loaded and the GITHUB_TOKEN in the environment can't write, so git uses gh's own login.
slug=$(node -p 'require("./package.json").repository.url.match(/github\.com[/:](.+?)(\.git)?$/)[1]')
push=(env -u GITHUB_TOKEN git -c credential.helper= -c 'credential.helper=!env -u GITHUB_TOKEN gh auth git-credential'
  push -q "https://github.com/$slug.git" "${moved[@]}")
if [ "$dry" = 1 ]; then echo "${push[*]}"; else "${push[@]}"; echo "retag: moved ${#moved[@]} tags"; fi
