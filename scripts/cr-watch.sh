#!/usr/bin/env bash
# cr-watch.sh <log|-> [replay]   one line per cr:test / cr:drive transition, for a Monitor.
#
#   ./scripts/cr-watch.sh /tmp/cr-test.log        first arm: replays the whole log, then follows
#   ./scripts/cr-watch.sh /tmp/cr-test.log 10     re-arm after a Monitor expiry: last 10 lines, then follows
#   ./scripts/cr-watch.sh - < some.log            dry run on a captured log
#   ./scripts/cr-watch.sh heartbeat /tmp/cr-test.log   every CR_WATCH_HEARTBEAT s (20): "still: <last line> · no errors
#                                                      in the last 20s" (or an "errors:" line with the count and the
#                                                      last one, from `pnpm logs errors`), so a quiet stage still
#                                                      produces a line and "still running" also means "not erroring";
#                                                      ends on the verdict
#
# Ends on the verdict: sed quits, tail dies on its next write (the JSON always has one).
# One sed stage directly after tail on purpose — only the stage tail writes to can kill tail
# with SIGPIPE; a grep in between would keep tail alive until the Monitor expires on a PASS.
# sed -u, not awk: mawk fills its input buffer before scanning a pipe, so under tail -F nothing
# comes out until an EOF that never arrives. sed -u reads and flushes per line.
set -u
log=${1:?log file, or - for stdin, or heartbeat <log>}
if [ "$log" = heartbeat ]; then
  hb_log=${2:?log file}
  every=${CR_WATCH_HEARTBEAT:-20}
  logs_sh="$(cd "$(dirname "$0")" && pwd)/logs.sh"                  # the stack's error log (Loki), same as `pnpm logs errors`
  while sleep "$every"; do
    grep -q '^  "verdict": ' -- "$hb_log" 2>/dev/null && exit 0     # the run is over; the other watch reported it
    last=$(tail -n 1 -- "$hb_log" 2>/dev/null | cut -c1-120)
    case $last in *ELIFECYCLE*) exit 0;; esac                       # died without a verdict; the Bash completion said so
    errs=$("$logs_sh" errors --since="${every}s" 2>/dev/null)
    n=$(printf '%s' "$errs" | grep -c .)
    if [ "$n" -gt 0 ]; then
      echo "still: ${last:-(no log yet)}"
      echo "errors: $n in the last ${every}s; last: $(printf '%s\n' "$errs" | tail -n 1 | cut -c1-160)"
    else
      echo "still: ${last:-(no log yet)} · no errors in the last ${every}s"
    fi
  done
  exit 0
fi
replay=${2:-+1}                       # +1 = whole file on first arm; 10 = re-arm
if [ "$log" = - ]; then cat; else tail -n "$replay" -F -- "$log"; fi \
| sed -u -n -E \
  -e '/^  "verdict": /{p;q;}' \
  -e '/^[0-9]{2}:[0-9]{2}:[0-9]{2} (status:|activity |phase |seed |  soft:|assert |resume:|  skipped @|created CR|instantiated CR|attaching to CR|CR[- ]|workflow started|webhook is off|session |ticket |PR |closed PR|target )/{/: pending$/!p;d;}' \
  -e '/produced no deliverable|timeout after|requires the webhook OFF|not starting|Error|error:|ERR_|ELIFECYCLE/p'
# Rule 1: the verdict JSON is pretty-printed, so its keys sit at two-space indent at line start.
#         A bare /"verdict"/ would also fire on a seed judge rejection, whose 422 body carries
#         "verdict":"reject" mid-line.
# Rule 2: transitions the harness logs with a timestamp. "pending" activity rows, the pin burst
#         at start and the 'scenario … — stamp' line are not events.
# Rule 3: every terminal line the harness, node or pnpm prints when a run dies without a verdict.
