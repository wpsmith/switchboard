#!/bin/sh
# MOCK: stand-in for `lavish-axi` inside the integration container. The real one needs a browser
# session, so it can't run here (spec 7).
#   lavish-axi                     prints $STUB_STATE/lavish-list.txt
#   lavish-axi poll <file> ...     prints $STUB_STATE/lavish-poll.txt once, then empties it
#                                  (a real poll uses up the notes; spike findings 3)
STATE=${STUB_STATE:?STUB_STATE must be set}
if [ "${1:-}" = poll ]; then
  if [ -f "$STATE/lavish-poll.txt" ]; then
    cat "$STATE/lavish-poll.txt"
    : > "$STATE/lavish-poll.txt"
  fi
  exit 0
fi
cat "$STATE/lavish-list.txt" 2>/dev/null
exit 0
