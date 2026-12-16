# Shared by scripts/prod-copy/*.sh (_plans/prod-copy-to-local.md): where the copy lives, the
# guard every script runs first, and how a source instance is found. Sourced, never run.
#
# The copy is a throwaway stack on mac02 (compose project `rogo-copy`) holding one production
# instance's database and the repositories it governs. Nothing here writes on a source box:
# every ssh command below reads (`grep`, `ls`, `pg_dump` to stdout, rsync FROM it).

# The box's source root, and the product folder the copy's `_copy/` sits in
# (`_docs/repo-management.md`, the `_<env>/` rule). Overridable for the tests only.
COPY_BOX_SOURCE_ROOT="${ROGO_COPY_BOX_SOURCE_ROOT:-$HOME/_source}"
COPY_PRODUCT_DIR="$COPY_BOX_SOURCE_ROOT/shyfox/rogo-core"
COPY_DIR="$COPY_PRODUCT_DIR/_copy"
COPY_PROJECT=rogo-core-copy
# Outside `_copy/`, so `copy:down` keeps it.
COPY_BASELINE="$COPY_PRODUCT_DIR/copy-baseline.json"
# The drive's copies of each instance's dumps (the admin's `backups` service).
COPY_STORAGE_ROOT="${ROGO_COPY_STORAGE_ROOT:-/Volumes/Storage01}"
# The copy's port block: base + 40000 (local +10000, slots +20000..+23000, develop +30000),
# registered in ~/_source/ports.md. Its tailnet origin is :45443.
COPY_OFF=37000
COPY_HTTPS_PORT=$((5443 + COPY_OFF))
# A source box's non-interactive PATH may miss docker (mac04's has no /usr/local/bin).
COPY_REMOTE_PATH='PATH=/usr/local/bin:/opt/homebrew/bin:$PATH'

copy_die() { echo "copy: $*" >&2; exit 1; }
copy_say() { echo "copy: $*"; }

# 1.5 — the guard. A project that is not the copy's refuses, by name for the ones that hold
# real data; a folder that is not `_copy/` refuses too.
copy_guard_project() {
  local p="$1"
  case "$p" in
    rogo | rogo-local | rogo-develop | rogo-e2e-* | rogo-prod-* | rogo-box)
      copy_die "REFUSED project '$p' is not the copy's ($COPY_PROJECT)" ;;
    "$COPY_PROJECT") ;;
    *) copy_die "REFUSED project '$p' is not the copy's ($COPY_PROJECT)" ;;
  esac
}
copy_guard_dir() {
  local d="${1%/}"
  [ "$d" = "$COPY_DIR" ] || copy_die "REFUSED folder '$d' is not the copy's ($COPY_DIR)"
  [ "$(basename "$d")" = _copy ] || copy_die "REFUSED folder '$d' is not a _copy/ folder"
}
copy_guard() { copy_guard_project "$COPY_PROJECT"; copy_guard_dir "$COPY_DIR"; }

# 2.1 — an instance's box, compose project and backup folder, from its folder on this box.
# `prod` is Rogo's prod (`_prod/box`), `prod-<name>` a named instance (`_prod-<name>/box`,
# its ROGO_PROJECT read on the box, one key; the .env never leaves it).
copy_resolve() {
  local inst="$1" envdir box project
  case "$inst" in
    prod) envdir=_prod ;;
    prod-*) envdir="_$inst" ;;
    *) copy_die "REFUSED unknown instance '$inst' (prod, prod-<name>)" ;;
  esac
  [ -f "$COPY_PRODUCT_DIR/$envdir/box" ] ||
    copy_die "REFUSED unknown instance '$inst': no $COPY_PRODUCT_DIR/$envdir/box"
  box="$(tr -d '[:space:]' < "$COPY_PRODUCT_DIR/$envdir/box")"
  [ -n "$box" ] || copy_die "REFUSED $envdir/box is empty"
  if [ "$inst" = prod ]; then
    project=rogo-core-prod
  else
    project="$(ssh -o BatchMode=yes "$box" \
      "grep '^ROGO_PROJECT=' '$COPY_BOX_SOURCE_ROOT/shyfox/rogo-core/$envdir/.env'" | sed 's/^ROGO_PROJECT=//')" ||
      copy_die "cannot read ROGO_PROJECT for $inst on $box"
    [ -n "$project" ] || copy_die "REFUSED $inst has no ROGO_PROJECT on $box"
    [ "$project" != rogo ] || copy_die "REFUSED $inst names ROGO_PROJECT=rogo"
  fi
  [ "$project" = "rogo-core-$inst" ] || copy_die "REFUSED unexpected Core source project"
  SRC_INSTANCE="$inst"
  SRC_ENVDIR="$envdir"
  SRC_BOX="$box"
  SRC_PROJECT="$project"
  SRC_PG="$project-postgres-1"
  SRC_API="$project-api-1"
  SRC_BACKUPS="$COPY_STORAGE_ROOT/rogo/shyfox/rogo-core/$envdir/backups"
}

# A read on the source box, docker on its PATH. `-n`: ssh never reads this script's stdin, which
# inside a `while read` loop is the loop's own input (it took every repo after the first).
copy_remote() { ssh -n -o BatchMode=yes "$SRC_BOX" "$COPY_REMOTE_PATH; $*"; }

# rsync FROM the source box. A running CR's worktree changes under it: pnpm's per-task run state
# comes and goes (excluded), and a file that vanishes mid-copy (rsync's 24) is not a failure.
copy_pull() {
  local rc=0
  rsync -a --delete --exclude='.pnpm-task-run-state-v1/' -e 'ssh -o BatchMode=yes' "$SRC_BOX:$1" "$2" </dev/null || rc=$?
  [ "$rc" = 0 ] || [ "$rc" = 24 ] || copy_die "rsync $SRC_BOX:$1 failed ($rc)"
}

# Claude Code's transcripts, so a copied session resumes: the source's
# `<DATA_DIR>/harness/claude_code/projects/` pulled into a staging folder beside the copy's, then
# renamed onto the copy's paths and merged in (transcripts.mjs). Only `projects/`: the harness
# folder's credentials and settings stay on the source.
# copy_transcripts <src_data> <src_root> <copy_data> <copy_root>
copy_transcripts() {
  local from="$1/harness/claude_code/projects" dest="$3/harness/claude_code/projects"
  local staged="$3/harness/claude_code/.projects-from-$SRC_INSTANCE"
  copy_remote "test -d '$from'" || { copy_say "claude transcripts: none on $SRC_BOX — skipped"; return 0; }
  mkdir -p "$staged"
  copy_pull "$from/" "$staged/"
  node "$(dirname "${BASH_SOURCE[0]}")/transcripts.mjs" "$staged" "$dest" "$1" "$2" "$3" "$4" ||
    copy_die "claude transcripts: rehoming into $dest failed"
}
