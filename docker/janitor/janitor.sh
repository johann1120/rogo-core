#!/bin/sh
# janitor.sh — the box janitor's Docker side: a loop in a sidecar in the box's `rogo-box` stack.
#
#   janitor.sh [--once] [--dry-run]
#
# Every stack on the box (local, develop, prod, e2e, CR previews) shares one Docker daemon, so
# one janitor per daemon: it runs as the `janitor` service of docker-compose.box.yml, in the
# official `docker:<version>-cli` image with the host's socket, a container loop like `backup`
# (not cron/launchd — the same compose runs unchanged on any box). Read
# `_docs/environments.md`, "Disk on the box", first.
#
# It reads no CR status. What needs one — a labelled object of an ended or failed CR — is the
# per-stack leftover reaper's (apps/api/src/change-requests/core/cleanup/). The janitor's rules
# need only the object itself, and it removes ONLY:
#
#   exited containers  carrying non-empty `rogo.stack` AND `rogo.cr-id` labels (any stack's: every
#                      `rogo.stack` on this daemon is Rogo's), state `exited`, more than
#                      JANITOR_EXITED_HOURS after `State.FinishedAt` (never creation time), and
#                      NOT part of a compose project (`com.docker.compose.project` absent) — a
#                      stopped compose stack, a preview's included, is never the janitor's;
#   labelled images    carrying non-empty `rogo.stack` AND `rogo.cr-id` labels, used by no
#                      container (running or not), created more than
#                      max(JANITOR_IMAGE_DAYS, JANITOR_FAILED_GRACE_DAYS) days ago.
#
# Never an unlabelled object, a base image, another project's object, a volume, a network, the
# build cache; never `prune`, never `-f`. Docker's `--filter` only narrows the listing: every
# rule is checked again on what `inspect` says. A removal of something already gone is fine,
# and one object's failure is logged and the pass goes on.
#
# It also REPORTS, and removes nothing for: images named `^(rogo-)?cr[0-9]+-` without a
# `rogo.cr-id` label (an agent's that ignored the standard), dangling volumes with their sizes,
# and the ten largest images.
#
# Knobs (env, read once at start; a bad value is logged and its default used):
#   JANITOR_MODE               delete | report-only (default delete; anything else = report-only)
#   JANITOR_INTERVAL_SECONDS   between passes (default 86400, at least 60)
#   JANITOR_EXITED_HOURS       exited-container age (default 24)
#   JANITOR_IMAGE_DAYS         labelled-image age (default 7)
#   JANITOR_FAILED_GRACE_DAYS  the reaper's failed-CR grace (default 7, mirrors
#                              workflow.leftoverReaperFailedGraceDays); an image is kept at least
#                              this long, so a failed CR's image outlives its grace
#
# Flags:
#   --once     one pass, then exit (0 clean, 1 when a removal or a docker call failed)
#   --dry-run  one pass in report-only, whatever JANITOR_MODE says, then exit
#
# Logs one line per action or report and a summary per pass, to stdout (Loki keeps it).
#
# POSIX sh: the image's shell is busybox ash. No `set -e`: a failing docker call is that
# object's failure, never the end of the pass.

set -u
set -f   # no pathname expansion anywhere: tags are split on spaces, never globbed

PROG=janitor

usage() {
  cat <<'EOF'
Usage:
  janitor.sh [--once] [--dry-run]

Removes exited Rogo containers and unused Rogo images it can prove are disposable by their
labels, and reports unlabelled cr<N>-* images, dangling volumes and the largest images.
Read _docs/environments.md, "Disk on the box".

Flags:
  --once     one pass, then exit (0 clean, 1 when something failed)
  --dry-run  one pass in report-only (removes nothing), then exit

Environment (all optional):
  JANITOR_MODE               delete | report-only (default delete)
  JANITOR_INTERVAL_SECONDS   seconds between passes (default 86400, at least 60)
  JANITOR_EXITED_HOURS       exited containers older than this many hours go (default 24)
  JANITOR_IMAGE_DAYS         unused labelled images older than this many days go (default 7)
  JANITOR_FAILED_GRACE_DAYS  and never sooner than this (default 7, the reaper's grace)
EOF
}

ONCE=0
DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --once)    ONCE=1 ;;
    --dry-run) DRY_RUN=1; ONCE=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '%s: unknown argument: %s\n\n' "$PROG" "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

log() { printf '%s janitor %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"; }

# knob NAME DEFAULT — a whole number from the environment into $KNOB, or the default with a
# `config` line naming the bad value: a typo must not silently become "remove everything".
knob() {
  eval "_value=\${$1:-}"
  # shellcheck disable=SC2154 # _value is set by the eval above
  case "$_value" in
    '')         KNOB="$2" ;;
    *[!0-9]*)   log "config $1='$_value' is not a whole number; using $2"; KNOB="$2" ;;
    *)          KNOB="$_value" ;;
  esac
}

case "${JANITOR_MODE:-delete}" in
  delete)      MODE=delete ;;
  report-only) MODE=report-only ;;
  *)           log "config JANITOR_MODE='${JANITOR_MODE}' is neither delete nor report-only; using report-only"
               MODE=report-only ;;
esac
[ "$DRY_RUN" -eq 1 ] && MODE=report-only

knob JANITOR_INTERVAL_SECONDS 86400;  INTERVAL="$KNOB"
knob JANITOR_EXITED_HOURS 24;         EXITED_HOURS="$KNOB"
knob JANITOR_IMAGE_DAYS 7;            IMAGE_DAYS="$KNOB"
knob JANITOR_FAILED_GRACE_DAYS 7;     GRACE_DAYS="$KNOB"
if [ "$INTERVAL" -lt 60 ]; then
  log "config JANITOR_INTERVAL_SECONDS=$INTERVAL is under 60; using 60"
  INTERVAL=60
fi
# A failed CR's image is kept through the reaper's grace; 0 (the failed rule off) adds nothing.
IMAGE_AGE_DAYS="$IMAGE_DAYS"
[ "$GRACE_DAYS" -gt "$IMAGE_AGE_DAYS" ] && IMAGE_AGE_DAYS="$GRACE_DAYS"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/janitor.XXXXXX")" || { printf '%s: cannot create a temp folder\n' "$PROG" >&2; exit 1; }
SLEEP_PID=""
trap 'rm -rf "$WORK"' EXIT
on_signal() {
  [ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null
  log "stop: signal received"
  exit 0
}
trap on_signal TERM INT

# ── helpers ────────────────────────────────────────────────────────────────────

# RFC 3339 (`2026-10-13T18:37:01.123Z`, `2026-10-14T09:02:07.29-04:00`) to seconds since the
# epoch, printed; nothing and status 1 when the text is not one. Docker writes a container's
# FinishedAt in UTC but an image's Created with the daemon's offset, so the zone is applied.
to_epoch() {
  printf '%s\n' "$1" | awk '
    function days(y, m, d,   era, yoe, doy, doe) {   # days since 1970-01-01, proleptic Gregorian
      y -= (m <= 2)
      era = int((y >= 0 ? y : y - 399) / 400)
      yoe = y - era * 400
      doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
      doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
      return era * 146097 + doe - 719468
    }
    {
      if ($0 !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9](\.[0-9]+)?(Z|[+-][0-9][0-9]:[0-9][0-9])$/) exit 1
      off = 0
      if (substr($0, length($0)) != "Z") {
        z = substr($0, length($0) - 5)
        off = (substr(z, 2, 2) * 3600 + substr(z, 5, 2) * 60) * (substr(z, 1, 1) == "-" ? -1 : 1)
      }
      t = days(substr($0, 1, 4) + 0, substr($0, 6, 2) + 0, substr($0, 9, 2) + 0) * 86400 \
        + substr($0, 12, 2) * 3600 + substr($0, 15, 2) * 60 + substr($0, 18, 2) - off
      printf "%.0f\n", t
      found = 1
    }
    END { exit(found ? 0 : 1) }'
}

# The awk functions that turn docker's human sizes (`4.91GB`, `820.8MB`, `4.553kB`) into bytes
# and back. Docker prints decimal units; binary ones are read too.
AWK_SIZES='
  function bytes(s,   n, u) {
    n = s + 0; u = s; sub(/^[0-9.]+/, "", u)
    if (u == "B" || u == "")   return n
    if (u == "kB" || u == "KB") return n * 1e3
    if (u == "MB")  return n * 1e6
    if (u == "GB")  return n * 1e9
    if (u == "TB")  return n * 1e12
    if (u == "PB")  return n * 1e15
    if (u == "KiB") return n * 1024
    if (u == "MiB") return n * 1048576
    if (u == "GiB") return n * 1073741824
    if (u == "TiB") return n * 1099511627776
    return 0
  }
  function human(b) {
    if (b >= 1e12) return sprintf("%.2fTB", b / 1e12)
    if (b >= 1e9)  return sprintf("%.2fGB", b / 1e9)
    if (b >= 1e6)  return sprintf("%.1fMB", b / 1e6)
    if (b >= 1e3)  return sprintf("%.1fkB", b / 1e3)
    return sprintf("%dB", b)
  }'

# Docker's template prints `<no value>` for a label a nil label map does not have.
novalue() { [ "$1" = '<no value>' ] && return 0; [ -z "$1" ]; }
# A label value the janitor will act on: the characters of a compose project name or a UUID.
# Anything else (a separator in a value would shift the inspect fields) keeps the object.
is_token() { case "$1" in ''|*[!A-Za-z0-9._-]*) return 1 ;; esac; return 0; }
first_err() { head -n 1 "$WORK/err" 2>/dev/null | tr -d '\r' | grep . || printf 'no output'; }
is_gone() { grep -qiE 'no such (container|image|object)|not found' "$WORK/err" 2>/dev/null; }
short() { _s="${1#sha256:}"; printf '%.12s' "$_s"; }
count() { eval "$1=\$(($1 + 1))"; }

# remove KIND WHAT ARGS… — `docker ARGS…`, or only the line saying it would, in report-only.
remove() {
  _kind="$1"; _what="$2"; shift 2
  if [ "$MODE" = report-only ]; then
    log "would-remove $_kind $_what"
    count "${_kind}_would"
    return
  fi
  if docker "$@" >/dev/null 2>"$WORK/err"; then
    log "removed $_kind $_what"
    count "${_kind}_removed"
  elif is_gone; then
    log "gone $_kind $_what (already removed)"
  else
    log "failed $_kind $_what: $(first_err)"
    count "${_kind}_failed"
  fi
}

keep() {  # keep KIND WHAT REASON
  log "keep $1 $2: $3"
  count "${1}_kept"
}

# ── 7.2 exited containers ──────────────────────────────────────────────────────

CONTAINER_FMT='{{.Id}}|{{.Name}}|{{.State.Status}}|{{.State.FinishedAt}}|{{index .Config.Labels "rogo.stack"}}|{{index .Config.Labels "rogo.cr-id"}}|{{index .Config.Labels "rogo.cr"}}|{{index .Config.Labels "com.docker.compose.project"}}'

sweep_containers() {
  _cutoff=$((NOW - EXITED_HOURS * 3600))
  if ! docker ps --all --quiet --no-trunc --filter status=exited \
      --filter label=rogo.stack --filter label=rogo.cr-id >"$WORK/containers" 2>"$WORK/err"; then
    log "failed list containers: $(first_err)"
    count container_failed
    return
  fi
  while IFS= read -r _id || [ -n "$_id" ]; do
    [ -n "$_id" ] || continue
    if ! docker container inspect --format "$CONTAINER_FMT" "$_id" >"$WORK/one" 2>"$WORK/err"; then
      is_gone && continue
      log "failed inspect container $(short "$_id"): $(first_err)"
      count container_failed
      continue
    fi
    IFS='|' read -r cid name status finished stack crid cr project <"$WORK/one"
    name="${name#/}"
    novalue "$stack" && stack=''
    novalue "$crid" && crid=''
    novalue "$cr" && cr=''
    novalue "$project" && project=''
    what="$name ($(short "$cid")) stack=$stack cr=$cr cr-id=$crid"
    if [ "${#cid}" -ne 64 ] || ! is_token "$cid"; then
      keep container "$what" "unreadable id"; continue
    fi
    if ! is_token "$stack" || ! is_token "$crid"; then
      keep container "$what" "no usable rogo.stack and rogo.cr-id labels"; continue
    fi
    if [ -n "$project" ]; then
      keep container "$what" "compose project '$project' — a stopped compose stack is never the janitor's"; continue
    fi
    if [ "$status" != exited ]; then
      keep container "$what" "state $status"; continue
    fi
    if ! fin="$(to_epoch "$finished")"; then
      keep container "$what" "unreadable FinishedAt '$finished'"; continue
    fi
    if [ "$fin" -ge "$_cutoff" ]; then
      keep container "$what" "exited $finished, not yet ${EXITED_HOURS}h ago"; continue
    fi
    remove container "$what exited=$finished" container rm --volumes "$cid"
  done <"$WORK/containers"
}

# ── 7.2 labelled images ────────────────────────────────────────────────────────

IMAGE_FMT='{{.Id}}|{{.Created}}|{{index .Config.Labels "rogo.stack"}}|{{index .Config.Labels "rogo.cr-id"}}|{{index .Config.Labels "rogo.cr"}}|{{join .RepoTags " "}}'

# The image ids every container, running or not, was created from, into $WORK/in-use. Status 1
# when that cannot be known: then no image is removed this pass.
images_in_use() {
  : >"$WORK/in-use"
  docker ps --all --quiet --no-trunc >"$WORK/all-containers" 2>"$WORK/err" || return 1
  while IFS= read -r _c || [ -n "$_c" ]; do
    [ -n "$_c" ] || continue
    if docker container inspect --format '{{.Image}}' "$_c" >>"$WORK/in-use" 2>"$WORK/err"; then
      continue
    fi
    is_gone && continue   # a container that is gone holds nothing
    return 1
  done <"$WORK/all-containers"
  return 0
}

sweep_images() {
  _cutoff=$((NOW - IMAGE_AGE_DAYS * 86400))
  if ! docker image ls --quiet --no-trunc --filter label=rogo.cr-id >"$WORK/images.raw" 2>"$WORK/err"; then
    log "failed list images: $(first_err)"
    count image_failed
    return
  fi
  sort -u "$WORK/images.raw" | grep . >"$WORK/images"
  [ -s "$WORK/images" ] || return
  if ! images_in_use; then
    log "failed images: cannot tell which images containers use ($(first_err)); no image removed this pass"
    count image_failed
    return
  fi
  while IFS= read -r _id || [ -n "$_id" ]; do
    if ! docker image inspect --format "$IMAGE_FMT" "$_id" >"$WORK/one" 2>"$WORK/err"; then
      is_gone && continue
      log "failed inspect image $(short "$_id"): $(first_err)"
      count image_failed
      continue
    fi
    IFS='|' read -r iid created stack crid cr tags <"$WORK/one"
    novalue "$stack" && stack=''
    novalue "$crid" && crid=''
    novalue "$cr" && cr=''
    novalue "$tags" && tags=''
    tags="$(printf '%s' "$tags" | tr ' ' '\n' | grep -v -e '^<none>:<none>$' -e '^$' | tr '\n' ' ')"
    tags="${tags% }"
    what="${tags:-<untagged>} ($(short "$iid")) stack=$stack cr=$cr cr-id=$crid"
    case "$iid" in
      sha256:*) ;;
      *) keep image "$what" "unreadable id"; continue ;;
    esac
    if [ "${#iid}" -ne 71 ] || ! is_token "${iid#sha256:}"; then
      keep image "$what" "unreadable id"; continue
    fi
    if ! is_token "$stack" || ! is_token "$crid"; then
      keep image "$what" "no usable rogo.stack and rogo.cr-id labels"; continue
    fi
    if grep -qxF -- "$iid" "$WORK/in-use"; then
      keep image "$what" "used by a container"; continue
    fi
    if ! made="$(to_epoch "$created")"; then
      keep image "$what" "unreadable Created '$created'"; continue
    fi
    if [ "$made" -ge "$_cutoff" ]; then
      keep image "$what" "created $created, not yet ${IMAGE_AGE_DAYS} days ago"; continue
    fi
    # By each tag, so the image goes with its last one; untagged, by id. Never `-f`: an image a
    # container took up since the check is Docker's refusal, logged, not a forced removal.
    if [ -n "$tags" ]; then
      # shellcheck disable=SC2086 # deliberate split: one argument per tag (globbing is off)
      remove image "$what created=$created" image rm $tags
    else
      remove image "$what created=$created" image rm "$iid"
    fi
  done <"$WORK/images"
}

# ── 7.3 reports ────────────────────────────────────────────────────────────────

# Every image the daemon lists, one line per tag: id|repository|tag|size.
list_images() {
  docker image ls --format '{{.ID}}|{{.Repository}}|{{.Tag}}|{{.Size}}' >"$WORK/image-ls" 2>"$WORK/err"
}

report_unlabelled() {
  awk -F'|' '$2 ~ /^(rogo-)?cr[0-9]+-/' "$WORK/image-ls" >"$WORK/cr-named"
  cut -d'|' -f1 "$WORK/cr-named" | sort -u >"$WORK/cr-ids"
  while IFS= read -r _id || [ -n "$_id" ]; do
    [ -n "$_id" ] || continue
    if ! docker image inspect --format '{{index .Config.Labels "rogo.cr-id"}}' "$_id" >"$WORK/one" 2>"$WORK/err"; then
      is_gone && continue
      log "note cannot read image $_id's labels: $(first_err)"
      continue
    fi
    _crid="$(head -n 1 "$WORK/one")"
    novalue "$_crid" || continue
    _refs="$(awk -F'|' -v id="$_id" '$1 == id { printf "%s%s:%s", (n++ ? " " : ""), $2, $3 }' "$WORK/cr-named")"
    _size="$(awk -F'|' -v id="$_id" '$1 == id { print $4; exit }' "$WORK/cr-named")"
    log "report unlabelled-cr-image $_refs ($_id) $_size — no rogo.cr-id label; removing it is the operator's call"
    count unlabelled_reported
  done <"$WORK/cr-ids"
}

report_volumes() {
  if ! docker volume ls --quiet --filter dangling=true >"$WORK/volumes" 2>"$WORK/err"; then
    log "failed report dangling volumes: $(first_err)"
    count report_failed
    return
  fi
  grep . "$WORK/volumes" >"$WORK/volumes.ne"
  if [ ! -s "$WORK/volumes.ne" ]; then
    log "report dangling-volumes none"
    return
  fi
  # Sizes cost a walk of every volume (tens of seconds), so only when there is one to size.
  if ! docker system df --verbose --format '{{range .Volumes}}{{.Name}}|{{.Size}}{{println}}{{end}}' \
      >"$WORK/volume-sizes" 2>"$WORK/err"; then
    log "note volume sizes unknown, 'docker system df' failed: $(first_err)"
    : >"$WORK/volume-sizes"
  fi
  awk -F'|' "$AWK_SIZES"'
    FILENAME == ARGV[1] { if ($1 != "") size[$1] = $2; next }
    $0 != "" { s = ($0 in size) ? size[$0] : "?"; printf "%.0f|%s|%s\n", bytes(s), $0, s }
  ' "$WORK/volume-sizes" "$WORK/volumes.ne" | sort -t'|' -k1,1nr >"$WORK/volume-report"
  while IFS='|' read -r _b _name _size || [ -n "$_name" ]; do
    log "report dangling-volume $_name $_size"
    count dangling_reported
  done <"$WORK/volume-report"
  log "report dangling-volumes $dangling_reported, $(awk -F'|' "$AWK_SIZES"' { t += $1 } END { print human(t) }' "$WORK/volume-report") in all (sizes from docker system df; removing one is the operator's call)"
}

report_largest() {
  awk -F'|' "$AWK_SIZES"'
    $1 != "" {
      ref = ($2 == "<none>" ? "<untagged>" : $2 ":" $3)
      printf "%.0f|%s|%s|%s\n", bytes($4), $1, ref, $4
    }' "$WORK/image-ls" | sort -t'|' -k1,1nr | awk -F'|' '!seen[$2]++' | head -n 10 >"$WORK/largest"
  _n=0
  while IFS='|' read -r _b _id _ref _size || [ -n "$_id" ]; do
    _n=$((_n + 1))
    log "report largest-image $_n $_size $_ref ($_id)"
  done <"$WORK/largest"
}

reports() {
  if ! list_images; then
    log "failed report images: $(first_err)"
    count report_failed
  else
    report_unlabelled
    report_largest
  fi
  report_volumes
}

# ── a pass ─────────────────────────────────────────────────────────────────────

pass() {
  container_removed=0; container_would=0; container_kept=0; container_failed=0
  image_removed=0; image_would=0; image_kept=0; image_failed=0
  unlabelled_reported=0; dangling_reported=0; report_failed=0
  if ! docker version --format '{{.Server.Version}}' >"$WORK/version" 2>"$WORK/err" \
      || [ -z "$(head -n 1 "$WORK/version")" ]; then
    log "skip pass: the Docker daemon does not answer: $(first_err)"
    return 1
  fi
  NOW="$(date +%s)"
  log "pass start mode=$MODE daemon=$(head -n 1 "$WORK/version")"
  sweep_containers
  sweep_images
  reports
  log "pass done mode=$MODE containers: removed=$container_removed would-remove=$container_would kept=$container_kept failed=$container_failed; images: removed=$image_removed would-remove=$image_would kept=$image_kept failed=$image_failed; reports: unlabelled-cr-images=$unlabelled_reported dangling-volumes=$dangling_reported failed=$report_failed"
  [ $((container_failed + image_failed + report_failed)) -eq 0 ]
}

log "start mode=$MODE interval=${INTERVAL}s exited-hours=$EXITED_HOURS image-days=$IMAGE_DAYS failed-grace-days=$GRACE_DAYS (images kept ${IMAGE_AGE_DAYS} days)"
while :; do
  pass
  rc=$?
  [ "$ONCE" -eq 1 ] && exit "$rc"
  sleep "$INTERVAL" &
  SLEEP_PID=$!
  wait "$SLEEP_PID"
  SLEEP_PID=""
done
