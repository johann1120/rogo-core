#!/usr/bin/env bash
#
# Single entry-point for looking at the central log stream (Loki).
# Replaces `docker logs <container>` for every cross-service question.
#
# Usage:
#   ./scripts/logs.sh errors [--since=15m]
#       Recent errors across every service. Default window: 15 minutes.
#
#   ./scripts/logs.sh <service> [--since=15m]
#       Tail one service. <service> matches the docker-compose service name:
#       api, web, postgres, redis, temporal, temporal-ui, loki, grafana,
#       alloy. On the develop project `api` also matches `api-develop`.
#
#   Every command takes --project=<compose project> (or LOGS_PROJECT=...).
#       Which stack's lines to read. Defaults to THIS clone's compose project.
#       Needed because the develop environment (docker-compose.develop.yml)
#       ships its logs into the DEV stack's Loki: without the selector,
#       `errors`, `audit` and the rest interleave the two environments.
#
#   ./scripts/logs.sh grep <pattern> [--since=15m]
#       Substring search across every service.
#
#   ./scripts/logs.sh corr <correlationId> [--since=1h]
#       Trace one request end-to-end via the pino correlationId label.
#
#   ./scripts/logs.sh cr <changeRequestId> [--level=debug|info|warn|error] [--since=…]
#       Everything one CR logged: every level (debug by default — lines with no
#       level, plain text, included), the operational lines AND its audit lines
#       (kind="audit") merged by time, oldest first, paged — never cut to the
#       newest. A line is the CR's when its text names the id (so its `cr-<id>`
#       workflow id too) — a superset of the structured metadata
#       `changeRequestId` (docker/alloy/base.alloy), which is copied from that
#       text, and the read that finds lines shipped before the metadata existed.
#       This stack's own services only (--project), plus the shared Temporal
#       server's lines, which name the CR by its workflow id. Default window: the
#       CR's lifetime — from its earliest line in Loki (up to 30 days back, the
#       longest retention) to now. Times are printed with their date.
#
#   ./scripts/logs.sh audit <changeRequestId|intakeId> [--since=24h]
#       The audit record for one CR, oldest first: every activity.started /
#       finished, ticket.opened / resolved, documents.delivered, submit.rejected
#       (its codes and the obligations it named), gate.decided, review.decided
#       (its attestation counts), ready_check.completed and obligation.judged
#       line the pipeline emitted for it (kind="audit"), every line in the
#       window — paged, never cut to the newest. Every other command HIDES these
#       lines — four per step would drown a tail.
#
#   ./scripts/logs.sh diagnose <changeRequestId>
#       One-shot incident bundle for a CR: snapshot (status, open tickets,
#       failing activities) + every correlationId it touches, with their logs
#       interleaved, plus recent errors. The "what's wrong with CR-X" command.
#       A stack with sign-in (develop, prod) needs ROGO_API_TOKEN=<bearer token>
#       (the same variable `pnpm --filter @rogo/api triage` reads); without it
#       the api answers 401 and the bundle says so.
#
#   ./scripts/logs.sh anomalies [--since=15m]
#       Triage funnel: error counts by service + the noisiest correlationIds
#       over the window (LogQL metric queries — no Prometheus). Each noisy id
#       is a one-keystroke handoff to `explain`/`diagnose`.
#
#   ./scripts/logs.sh explain <correlationId> [--since=15m]
#       LLM digest: feeds the correlationId's interleaved logs to Claude and
#       prints a plain timeline → likely root cause → suspect handler → next
#       step. Runs Claude Code on the subscription: requires CLAUDE_CODE_OAUTH_TOKEN
#       (else prints raw logs + errors loudly).
#
# Loki and the API are located by asking THIS repo's compose project which
# ports it actually published; override with LOKI_URL / API_URL. The stack must
# be up (`docker compose up -d`).

set -euo pipefail

# Never hard-code these ports. mac02 runs the dev stack and production off one
# clone: local is compose project `rogo-local` with every port offset by 10000
# (docker-compose.override.yml, gitignored and box-local), production is project
# `rogo` on the plain numbers. A literal localhost:3501 therefore pointed this
# script at PRODUCTION's Loki while the operator was debugging dev — `pnpm logs`
# answered with the wrong stack's lines, and `pnpm logs errors` reported nothing
# wrong no matter what dev was doing. Ask compose which port it published.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

compose_endpoint() {
  local svc="$1" container_port="$2"
  local mapped
  mapped="$(cd "$REPO_ROOT" && docker compose port "$svc" "$container_port" 2>/dev/null | tail -1 | tr -d '\r')"
  [[ -z "$mapped" ]] && return 1
  # `docker compose port` yields host:port — 0.0.0.0 is a bind address, not a
  # destination, so normalise it to a reachable host.
  echo "http://${mapped/0.0.0.0/127.0.0.1}"
}

resolve_endpoint() {
  local name="$1" svc="$2" container_port="$3" override="$4"
  if [[ -n "$override" ]]; then echo "$override"; return; fi
  if ! compose_endpoint "$svc" "$container_port"; then
    echo "logs: cannot find the $name port for this stack." >&2
    echo "      Is it up? \`docker compose ps $svc\` — or set ${name^^}_URL explicitly." >&2
    exit 1
  fi
}

LOKI="$(resolve_endpoint loki loki 3100 "${LOKI_URL:-}")"
API="$(resolve_endpoint api api 4500 "${API_URL:-}")"
SINCE_DEFAULT="15m"

# The `project` label (base.alloy sets it from the compose project) is what
# separates the environments that share one Loki — NOT `stack`, which is the
# same `rogo` on every stack by design. Default: the project of THIS clone,
# which is what every existing invocation meant.
default_project() {
  local name
  name="$(cd "$REPO_ROOT" && docker compose config --format json 2>/dev/null \
    | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name",""))' 2>/dev/null || true)"
  [[ -n "$name" ]] || { echo "logs: cannot tell this clone's compose project — pass --project=<name> or LOGS_PROJECT=<name>" >&2; exit 1; }
  echo "$name"
}
PROJECT="${LOGS_PROJECT:-}"

usage() {
  # The header comment, from line 3 to the first line that is not a comment.
  awk 'NR < 3 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"
  exit 1
}

# Parse --since=, --level= and --project= flags, leave positional args intact.
# SINCE_GIVEN says whether --since was typed, so a command with its own default
# window (`corr`'s 1h, `audit`'s 24h, `cr`'s lifetime) can tell it from the
# global 15m one.
parse_since() {
  SINCE="$SINCE_DEFAULT"
  SINCE_GIVEN=""
  LEVEL=""
  REMAINING=()
  for arg in "$@"; do
    case "$arg" in
      --since=*) SINCE="${arg#--since=}"; SINCE_GIVEN=1 ;;
      --level=*) LEVEL="${arg#--level=}" ;;
      --project=*) PROJECT="${arg#--project=}" ;;
      *) REMAINING+=("$arg") ;;
    esac
  done
  [[ -n "$PROJECT" ]] || PROJECT="$(default_project)"
  # Every stream selector below starts with this.
  SEL="stack=\"rogo\",project=\"$PROJECT\""
}

since_ns() {
  # Accept 5m / 1h / 24h / 30s. Convert to nanoseconds since epoch.
  #
  # Both date dialects, because this script runs in two places: a Mac (BSD
  # date, `-v-5M`) for the dev stack, and the Linux prod box over ssh (GNU
  # date, `-d '5 minutes ago'`) via `pnpm prod:logs`. BSD flags silently
  # produced an EMPTY start time on the box, which made every prod query
  # malformed and every `pnpm prod:logs` call die on unparseable JSON.
  local raw="$1"
  local n="${raw%[smhd]}"
  local u="${raw: -1}"
  local unit
  case "$u" in
    s) unit=seconds ;;
    m) unit=minutes ;;
    h) unit=hours ;;
    d) unit=days ;;
    *) echo "invalid --since=$raw (use e.g. 5m, 1h, 24h)" >&2; exit 1 ;;
  esac
  if date -u -v-1M +%s >/dev/null 2>&1; then
    local flag
    case "$u" in s) flag=S ;; m) flag=M ;; h) flag=H ;; d) flag=d ;; esac
    date -u -v-"${n}${flag}" +%s
  else
    date -u -d "${n} ${unit} ago" +%s
  fi
}

query_loki() {
  local query="$1" since="$2" limit="${3:-200}"
  local start_ns="$(since_ns "$since")000000000"
  curl -sG "$LOKI/loki/api/v1/query_range" \
    --data-urlencode "query=$query" \
    --data-urlencode "start=$start_ns" \
    --data-urlencode "limit=$limit" \
    --data-urlencode "direction=BACKWARD"
}

format() {
  # Renders Loki results as: "<HH:MM:SS> <service> [level] <msg> key=value ...".
  # Now that every container ships pino JSON (LOG_PRETTY=false), printing the
  # raw line would bury the message under req/res/header noise — the point of
  # structured logs is that the useful fields can be picked out.
  #
  # Reads one Loki response or several back to back (`query_loki_pages`, or two
  # queries' pages): every line once (by timestamp, stream and text — pages
  # overlap on their boundary timestamp, two queries on the lines both match),
  # oldest first. A `{"cut": …}` document becomes a closing line saying the read
  # stopped. `format dated` prints the date before the time.
  python3 -c '
import json, sys, datetime
import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)   # `| head` closes the pipe: die quietly like every other tool in a pipeline

# Pino request/response envelopes are enormous and rarely what is being looked
# for; the method+url and the status carry the same meaning in one field each.
NOISE = {"level","time","service","env","hostname","pid","name","v","msg","req","res"}

def fields(o):
    out = []
    req, res = o.get("req"), o.get("res")
    if isinstance(req, dict) and req.get("url"):
        out.append(str(req.get("method","?")) + " " + str(req["url"]))
    if isinstance(res, dict) and res.get("statusCode") is not None:
        out.append("-> " + str(res["statusCode"]))
    for k, v in o.items():
        if k in NOISE or v is None:
            continue
        if isinstance(v, (dict, list)):
            v = json.dumps(v, separators=(",", ":"))
        v = str(v).replace("\n", " ")
        if len(v) > 160:
            v = v[:157] + "..."
        out.append(k + "=" + v)
    return " ".join(out)

dated = len(sys.argv) > 1 and sys.argv[1] == "dated"
stamp = "%m-%d %H:%M:%S" if dated else "%H:%M:%S"
raw = sys.stdin.read()
docs, dec, i = [], json.JSONDecoder(), 0
while i < len(raw):
    while i < len(raw) and raw[i] in " \t\r\n":
        i += 1
    if i >= len(raw):
        break
    try:
        doc, i = dec.raw_decode(raw, i)
    except ValueError:
        break
    docs.append(doc)
rows, seen, cut = [], set(), None
for d in docs:
    if not isinstance(d, dict):
        continue
    if "cut" in d:
        cut = d["cut"]
        continue
    for s in (d.get("data") or {}).get("result", []):
      svc = s["stream"].get("service") or s["stream"].get("container", "?")
      lvl = s["stream"].get("level", "")
      for ts_ns, line in s["values"]:
        key = (ts_ns, svc, line)
        if key in seen:
            continue
        seen.add(key)
        ts = datetime.datetime.fromtimestamp(int(ts_ns) / 1e9, datetime.timezone.utc).strftime(stamp)
        line = line.rstrip("\n")
        try:
            o = json.loads(line)
            if not isinstance(o, dict):
                raise ValueError
            # A non-pino JSON line has no msg; keep it whole rather than lose it.
            body = " ".join(x for x in (str(o.get("msg", "")), fields(o)) if x) or line
        except (ValueError, TypeError):
            body = line          # web/next and other plain-text services
        rows.append((int(ts_ns), ts, svc, "[" + lvl + "]" if lvl else "", body))
rows.sort()
for _, ts, svc, marker, body in rows:
    print(f"{ts} {svc:>12} {marker:<8} {body[:400]}")
if cut is not None:
    print("(cut: stopped after " + str(cut.get("pages")) + " pages — narrow the window with --since or --level)")
' "$@"
}

# Instant LogQL METRIC query (the aggregation side `query_range` ignores). Used
# by `anomalies` — Loki computes the count over labels Alloy already extracts,
# so no Prometheus is needed. The range lives inside the expr, e.g. [15m].
query_loki_instant() {
  local query="$1"
  curl -sG "$LOKI/loki/api/v1/query" \
    --data-urlencode "query=$query"
}

# Renders an instant vector ({label -> count}) as "<count>  <label>", desc.
format_vector() {
  local label="$1"
  python3 -c '
import json, sys
import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)   # `| head` closes the pipe: die quietly like every other tool in a pipeline
label = sys.argv[1]
d = json.load(sys.stdin)
rows = []
for s in d.get("data", {}).get("result", []):
    key = s.get("metric", {}).get(label) or "(none)"
    val = int(float(s.get("value", [0, "0"])[1]))
    rows.append((val, key))
rows.sort(reverse=True)
if not rows:
    print("  (none)")
for val, key in rows:
    print(f"  {val:>5}  {key}")
' "$label"
}

# D3 — triage funnel. "Is anything abnormal in the last N minutes, and where?"
# Two LogQL metric queries: error rate by service, and the noisiest
# correlationIds. Each noisy id hands straight off to `explain`/`diagnose`.
anomalies() {
  local window="$SINCE"
  echo "--- error count by service (last $window) ---"
  query_loki_instant "sum by (service) (count_over_time({$SEL,level=\"error\",kind!=\"audit\"}[$window]))" \
    | format_vector service

  echo
  echo "--- noisiest correlationIds by errors (last $window) ---"
  query_loki_instant "topk(10, sum by (correlationId) (count_over_time({$SEL,level=\"error\",kind!=\"audit\"}[$window])))" \
    | format_vector correlationId

  echo
  echo "next: logs explain <correlationId>   |   logs corr <correlationId>"
}

# D2 — LLM digest of one correlationId's logs. Delegates to a small node script
# in apps/api (where the Agent SDK + env live). Explicit, no silent fallback: the
# node script prints raw logs and errors loudly if CLAUDE_CODE_OAUTH_TOKEN (the
# Claude subscription; no Anthropic API key, llm-provider-design D13) is unset.
explain() {
  [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs explain <correlationId> [--since=15m]" >&2; exit 1; }
  local cid="${REMAINING[0]}"
  local api_dir; api_dir="$(cd "$(dirname "$0")/../apps/api" && pwd)"
  LOKI_URL="$LOKI" pnpm --dir "$api_dir" exec tsx scripts/logs-explain.ts "$cid" "$SINCE"
}

# D1 — one-shot incident bundle for a change request. Reconstructs a trace at
# READ time by fanning out from every correlationId the CR's snapshot + event
# log mention, into Loki. Works today for any already-instrumented path and
# improves automatically as more code carries the id.
diagnose() {
  [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs diagnose <changeRequestId>" >&2; exit 1; }
  local crid="${REMAINING[0]}"
  # An hour ago, through `since_ns` (both date dialects: `date -v` is BSD-only and
  # left this empty on the Linux box).
  local since_iso
  since_iso="$(python3 -c 'import datetime, sys; print(datetime.datetime.fromtimestamp(int(sys.argv[1]), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))' "$(since_ns 1h)")"
  # A stack with sign-in (develop, prod) refuses an unauthenticated read: the
  # bearer token comes from ROGO_API_TOKEN, as for `pnpm --filter @rogo/api triage`.
  local auth=()
  [[ -n "${ROGO_API_TOKEN:-}" ]] && auth=(-H "Authorization: Bearer $ROGO_API_TOKEN")
  local snap events reply code
  reply="$(curl -sG -w '\n%{http_code}' "${auth[@]+"${auth[@]}"}" "$API/api/change-requests/$crid/snapshot" || true)"
  code="${reply##*$'\n'}"
  snap="${reply%$'\n'*}"
  if [[ "$code" == 401 || "$code" == 403 ]]; then
    echo "(the api answered $code — set ROGO_API_TOKEN=<bearer token> for a stack with sign-in)"
  fi
  events="$(curl -sG "${auth[@]+"${auth[@]}"}" "$API/api/change-requests/$crid/events" --data-urlencode "since=$since_iso" || true)"

  printf '%s' "$snap" | python3 -c '
import json, sys
import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)   # `| head` closes the pipe: die quietly like every other tool in a pipeline
try:
    d = json.load(sys.stdin).get("data", {})
except Exception:
    print("(snapshot unavailable — is the API up?)"); sys.exit(0)
cr = d.get("changeRequest", {})
num = cr.get("crNumber"); slug = cr.get("slug")
print(f"== CR-{num} {slug} ==")
status = cr.get("status"); branch = cr.get("featureBranchName"); target = cr.get("targetBranch")
print(f"status: {status}  branch: {branch}  target: {target}")
for t in d.get("openTickets", []):
    at = t.get("activityType"); k = t.get("kind"); st = t.get("status"); c = t.get("correlationId")
    print(f"open ticket: {at} kind={k} status={st} corr={c}")
recs = d.get("crActivityRecords", []) + [r for p in d.get("phases", []) for r in p.get("activityRecords", [])]
for r in [x for x in recs if x.get("status") in ("in_progress", "failed")][-10:]:
    at = r.get("activityType"); st = r.get("status"); err = r.get("errorMessage")
    print(f"activity: {at} status={st} err={err}")
'

  local cids
  cids="$(printf '%s%s' "$snap" "$events" | python3 -c '
import json, sys
import signal; signal.signal(signal.SIGPIPE, signal.SIG_DFL)   # `| head` closes the pipe: die quietly like every other tool in a pipeline
raw = sys.stdin.read()
cids = set()
def walk(o):
    if isinstance(o, dict):
        for k, v in o.items():
            if k == "correlationId" and isinstance(v, str) and v:
                cids.add(v)
            else:
                walk(v)
    elif isinstance(o, list):
        for x in o:
            walk(x)
dec = json.JSONDecoder(); i = 0; n = len(raw)
while i < n:
    while i < n and raw[i] in " \t\r\n":
        i += 1
    if i >= n:
        break
    try:
        obj, end = dec.raw_decode(raw, i)
    except Exception:
        break
    walk(obj); i = end
print("\n".join(sorted(cids)))
')"

  echo
  echo "--- correlated logs (1h) ---"
  while IFS= read -r cid; do
    [[ -z "$cid" ]] && continue
    echo "### corr $cid"
    query_loki "{$SEL,correlationId=\"$cid\",kind!=\"audit\"}" "1h" 500 | format
  done <<< "$cids"

  echo
  echo "--- recent errors (15m) ---"
  query_loki "{$SEL,level=\"error\",kind!=\"audit\"}" "15m" 100 | format
}

# audit-pipeline Phase 2 — one CR's audit record, oldest first. The lines are
# pino JSON with `kind: "audit"` (an Alloy label) and the CR id inside the
# envelope's `subject`; LogQL's json parser flattens that to
# `subject_changeRequestId`. Rendered as `<time> <type> <activityType>
# <record id> ...` so a step reads as one block: started, delivered, rejected,
# decided, checked, finished (or opened … resolved for an interactive one) —
# by `scripts/logs-audit-format.py`, which can be fed a page without a stack.
#
# in-session-doer-validation 10.2 — the doer's in-session checks have lines of
# their own: `ready_check.completed` (asked / must / confirmed / changed /
# unanswered) and one `obligation.judged` per judge round (its calls, and
# fixed / answered / none per call the doer was told); `submit.rejected` shows
# its rule codes and the obligation ids its findings named, the first few and
# a count of the rest.
#
# Stage 2 chunk 4g — the id may be a change request intake's too: a feature's
# run carries `subject.ownerId` in place of the CR. A CR made by intake starts
# with a line naming it (the api's `by-change-request`), whose own record
# `logs audit <intakeId>` shows.
#
# A review panel's runs (_plans/review-panels.md 5.3) carry `subject.panel`:
# a member's line shows its key (`[m1]`), the consolidator's `[consolidate]`.
audit() {
  local crid="$1"
  local since="$SINCE"
  [[ -n "$SINCE_GIVEN" ]] || since="24h"
  local origin
  origin="$(curl -sG "$API/api/cr-intake/by-change-request/$crid" 2>/dev/null | python3 -c '
import json, sys
try:
    d = (json.load(sys.stdin) or {}).get("data")
except ValueError:
    d = None
if d:
    print("made by intake " + str(d.get("number")) + " of " + str(d.get("workItemRef")) + " (" + str(d.get("id")) + ") — logs audit " + str(d.get("id")) + " for its record")
' || true)"
  [[ -n "$origin" ]] && echo "$origin"
  query_loki_pages "{$SEL,kind=\"audit\"} | json | subject_changeRequestId=\"$crid\" or subject_ownerId=\"$crid\"" "$since" \
    | python3 "$REPO_ROOT/scripts/logs-audit-format.py"
}

# Every line of a query in the window, oldest first, one Loki response per page —
# where `query_loki` asks for the NEWEST `limit` lines (`direction=BACKWARD`), so a
# CR with more audit lines than one page lost its oldest silently. Pages run
# FORWARD from the window's start; each next page starts AT the last one's final
# timestamp (inclusive, so lines sharing it are not skipped; the renderer drops
# the repeats), or one nanosecond after it when a whole page shared that one
# timestamp. After AUDIT_MAX_PAGES pages it stops and says so on stdout — a
# `{"cut": …}` document the renderer turns into a line naming what is missing.
AUDIT_PAGE_LINES=2000
AUDIT_MAX_PAGES=25

query_loki_pages() {
  local query="$1" since="$2"
  query_loki_pages_from "$query" "$(since_ns "$since")000000000"
}

# query_loki_pages from a start given in nanoseconds since the epoch.
query_loki_pages_from() {
  local query="$1" start_ns="$2"
  local pages=0 resp count last
  while :; do
    resp="$(curl -sG "$LOKI/loki/api/v1/query_range" \
      --data-urlencode "query=$query" \
      --data-urlencode "start=$start_ns" \
      --data-urlencode "limit=$AUDIT_PAGE_LINES" \
      --data-urlencode "direction=FORWARD")"
    printf '%s\n' "$resp"
    pages=$((pages + 1))
    read -r count last < <(printf '%s' "$resp" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except ValueError:
    print(0, 0); sys.exit()
ts = [int(v[0]) for s in (d.get("data") or {}).get("result", []) for v in s.get("values", [])]
print(len(ts), max(ts) if ts else 0)
')
    (( count < AUDIT_PAGE_LINES )) && break
    if (( pages >= AUDIT_MAX_PAGES )); then
      printf '{"cut":{"pages":%d}}\n' "$pages"
      break
    fi
    if [[ "$last" == "$start_ns" ]]; then start_ns=$((last + 1)); else start_ns="$last"; fi
  done
}

# The level label matcher for --level: pino's names and numbers, zap's names (the
# Temporal server), each level and everything worse. Empty for debug (and no
# --level): no level filter at all, so lines with no level label — plain text —
# are read too.
level_matcher() {
  local worse_than_warn="error|fatal|dpanic|panic|50|60"
  case "$1" in
    ""|debug) echo "" ;;
    info) echo "info|30|warn|40|$worse_than_warn" ;;
    warn) echo "warn|40|$worse_than_warn" ;;
    error) echo "$worse_than_warn" ;;
    *) echo "invalid --level=$1 (use debug, info, warn or error)" >&2; exit 1 ;;
  esac
}

# run-logging 1.2 — one CR's whole story, both channels (no `kind` filter). A
# line is the CR's when its text names the id (`|=`, so its `cr-<id>` workflow id
# too). That is also every line whose structured metadata `changeRequestId` is
# the id: Alloy copies that value from the same line's text (the frame's field,
# an audit line's subject, a `cr-<id>` workflow id), so a second read on
# `| changeRequestId="<id>"` could only return a subset — and on local it took
# three times as long as the substring read, which needs no JSON decode. The text
# read is also what finds a line shipped before base.alloy wrote the metadata.
# Stack isolation: this project's services, plus the Temporal server whatever
# its project (develop's Temporal is local's), which only a line naming this CR's
# workflow id gets past.
#
# The default window is the CR's lifetime: the pages run forward from 30 days
# back (720h — inside Loki's default max_query_length of 721h, and no stack keeps
# more), so the first page starts at the CR's earliest line and the last ends
# now.
CR_LIFETIME_LOOKBACK="720h"

cr() {
  local crid="$1"
  local levels; levels="$(level_matcher "$LEVEL")"
  local query="{stack=\"rogo\"} |= \"$crid\" | project=\"$PROJECT\" or service=\"temporal\""
  [[ -n "$levels" ]] && query="$query | level=~\"$levels\""
  local since="$CR_LIFETIME_LOOKBACK"
  [[ -n "$SINCE_GIVEN" ]] && since="$SINCE"
  local out
  out="$(query_loki_pages "$query" "$since" | format dated)"
  if [[ -z "$out" ]]; then
    echo "logs cr: no line names $crid${LEVEL:+ at $LEVEL or worse} since $since ago on project $PROJECT (another stack? --project=<name>)" >&2
    exit 1
  fi
  printf '%s\n' "$out"
}

main() {
  [[ $# -lt 1 ]] && usage
  local cmd="$1"; shift
  parse_since "$@"

  case "$cmd" in
    ticket|question|board|connection)
      [[ ${#REMAINING[@]} -ge 1 ]] || { echo "usage: logs $cmd <id> [--since=24h] [--json] [--expand]" >&2; exit 1; }
      [[ -n "$SINCE_GIVEN" ]] || SINCE="$CR_LIFETIME_LOOKBACK"
      python3 "$REPO_ROOT/scripts/logs-history.py" "$LOKI" "$API" "$PROJECT" "$cmd" "${REMAINING[0]}" "$(since_ns "$SINCE")000000000" "${REMAINING[@]:1}"
      ;;
    errors)
      query_loki "{$SEL,level=\"error\",kind!=\"audit\"}" "$SINCE" 200 | format
      ;;
    grep)
      [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs grep <pattern>" >&2; exit 1; }
      local pat="${REMAINING[0]}"
      query_loki "{$SEL,kind!=\"audit\"} |= \"$pat\"" "$SINCE" 200 | format
      ;;
    corr)
      [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs corr <correlationId>" >&2; exit 1; }
      local cid="${REMAINING[0]}"
      local window="1h"
      [[ -n "$SINCE_GIVEN" ]] && window="$SINCE"
      query_loki "{$SEL,correlationId=\"$cid\",kind!=\"audit\"}" "$window" 500 | format
      ;;
    cr)
      [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs cr <changeRequestId> [--level=debug|info|warn|error] [--since=…]" >&2; exit 1; }
      cr "${REMAINING[0]}"
      ;;
    audit)
      [[ ${#REMAINING[@]} -lt 1 ]] && { echo "usage: logs audit <changeRequestId|intakeId> [--since=24h]" >&2; exit 1; }
      audit "${REMAINING[0]}"
      ;;
    diagnose)
      diagnose
      ;;
    anomalies)
      anomalies
      ;;
    explain)
      explain
      ;;
    help|-h|--help)
      usage
      ;;
    *)
      # Treat as a service name. `service` is the compose service name, and the
      # develop project suffixes its three (`api-develop`, …), so `api` is a
      # prefix match with an optional `-<env>` — otherwise `pnpm logs api`
      # against develop matches nothing and prints an empty result, which is
      # worse than noise to notice.
      query_loki "{$SEL,service=~\"$cmd(-[a-z0-9]+)?\",kind!=\"audit\"}" "$SINCE" 200 | format
      ;;
  esac
}

main "$@"
