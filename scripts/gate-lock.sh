#!/bin/sh
# Usage: sh scripts/gate-lock.sh <command...>
# Runs the command while holding one of $SB_GATE_SLOTS (default 2) gate slots shared by every checkout on this Mac, so
# only that many heavy test runs go at once. A slot is a directory, $SB_GATE_LOCK_PREFIX.<n>
# (default /tmp/switchboard-gate.lock.<n>), holding the holder's pid; a slot whose pid is gone is taken over.
# Re-entrant: the command runs with SB_GATE_HELD=1, and a call that finds it set runs its command without taking
# another slot. So `gate-lock.sh npm run test:impact`, whose heavy steps lock again, holds one slot, not two (two such
# runs used to deadlock). /tmp/sb-gate-lock.sh, if present, only hands over to this script.
# SB_GATE_WAIT_MAX=<seconds> gives up (exit 75) after waiting that long for a slot; unset, it waits for good.
# Waiting, it says so once on stderr ("gate-lock: all N slots busy; waiting"), so a stuck gate shows why.
if [ -n "${SB_GATE_HELD:-}" ]; then exec "$@"; fi
SLOTS=${SB_GATE_SLOTS:-2}
PREFIX=${SB_GATE_LOCK_PREFIX:-/tmp/switchboard-gate.lock}
POLL=${SB_GATE_POLL:-10}
START=$(date +%s)
said=
while :; do
  i=1
  while [ "$i" -le "$SLOTS" ]; do
    L=$PREFIX.$i
    if mkdir "$L" 2>/dev/null; then
      echo $$ >"$L/pid"
      trap 'rm -f "$L/pid"; rmdir "$L" 2>/dev/null' EXIT INT TERM
      SB_GATE_HELD=1 "$@"
      exit $?
    fi
    p=$(cat "$L/pid" 2>/dev/null)
    if [ -n "$p" ] && ! ps -p "$p" >/dev/null 2>&1; then rm -f "$L/pid"; rmdir "$L" 2>/dev/null; continue 2; fi
    # No pid file in a slot over a minute old: macOS's periodic /tmp cleanup deletes old files but leaves the folder.
    if [ -z "$p" ] && [ -n "$(find "$L" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then rmdir "$L" 2>/dev/null; continue 2; fi
    i=$((i + 1))
  done
  if [ -n "${SB_GATE_WAIT_MAX:-}" ] && [ $(($(date +%s) - START)) -ge "$SB_GATE_WAIT_MAX" ]; then
    echo "gate-lock: gave up after ${SB_GATE_WAIT_MAX}s waiting for one of $SLOTS slots ($PREFIX.*)" >&2
    exit 75
  fi
  if [ -z "$said" ]; then echo "gate-lock: all $SLOTS slots busy ($PREFIX.*); waiting" >&2; said=1; fi
  sleep "$POLL"
done
