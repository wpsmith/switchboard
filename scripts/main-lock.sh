#!/bin/sh
# Usage: sh scripts/main-lock.sh acquire|release|status <owner>
# One merger into main at a time, across every agent on this Mac. The lock is a directory, $SB_MAIN_LOCK
# (default /tmp/switchboard-main.lock), holding the files owner and since (epoch seconds). acquire waits until the
# lock is free, says once on stderr that it is waiting, and succeeds at once if <owner> already holds it; a lock older
# than $SB_MAIN_LOCK_STALE seconds (default 3 h) is taken over. release frees it only for its owner (exit 1 otherwise).
# SB_MAIN_LOCK_POLL (default 10 s) is how often acquire looks again. /tmp/sb-main-lock.sh, if present, only hands over
# to this script.
L=${SB_MAIN_LOCK:-/tmp/switchboard-main.lock}
STALE=${SB_MAIN_LOCK_STALE:-10800}
POLL=${SB_MAIN_LOCK_POLL:-10}
cmd=$1
who=${2:-unknown}
now=$(date +%s)
case "$cmd" in
  acquire)
    said=
    while :; do
      if mkdir "$L" 2>/dev/null; then echo "$who" >"$L/owner"; echo "$now" >"$L/since"; echo "acquired by $who"; exit 0; fi
      # No since file (macOS's periodic /tmp cleanup deletes old files but leaves the folder): the folder's own age.
      since=$(cat "$L/since" 2>/dev/null || stat -f %m "$L" 2>/dev/null || echo "$now")
      owner=$(cat "$L/owner" 2>/dev/null)
      [ "$owner" = "$who" ] && { echo "already held by $who"; exit 0; }
      if [ $((now - since)) -gt "$STALE" ]; then
        echo "stale lock from $owner; taking it"
        rm -f "$L/owner" "$L/since"; rmdir "$L" 2>/dev/null
        continue
      fi
      [ -z "$said" ] && { echo "main-lock: held by ${owner:-?} since $since; waiting" >&2; said=1; }
      sleep "$POLL"
      now=$(date +%s)
    done ;;
  release)
    owner=$(cat "$L/owner" 2>/dev/null)
    if [ "$owner" = "$who" ]; then rm -f "$L/owner" "$L/since"; rmdir "$L"; echo "released by $who"
    else echo "not held by $who (owner: ${owner:-none})"; exit 1; fi ;;
  status)
    if [ -d "$L" ]; then echo "held by $(cat "$L/owner" 2>/dev/null) since $(cat "$L/since" 2>/dev/null)"; else echo free; fi ;;
  *) echo "usage: $0 acquire|release|status <owner>" >&2; exit 2 ;;
esac
