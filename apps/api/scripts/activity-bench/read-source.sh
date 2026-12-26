set -euo pipefail
cd "$(dirname "$0")"/../../../..
source scripts/prod-copy/lib.sh
[[ $1 =~ ^prod(-[a-z0-9]+)?$ ]] || exit 2
copy_resolve "$1"
case "$2" in
  sql)
    [[ $3 == SELECT* && $3 != *";"* && $3 != *'\'* ]] || exit 2
    printf '%s\n' "$3" | ssh -T -o BatchMode=yes "$SRC_BOX" "$COPY_REMOTE_PATH; docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=30000' $SRC_PG psql -XAtq -v ON_ERROR_STOP=1 -U rogo -d rogo"
    ;;
  pack)
    [[ $3 =~ ^[a-zA-Z0-9_/-]+$ && $3 != /* ]] || exit 2
    clone=$3
    shift 3
    for oid in "$@"; do [[ $oid =~ ^[a-f0-9]{40}$ ]] || exit 2; done
    copy_remote "docker exec $SRC_API sh -ec 'cd \"\$SOURCE_ROOT/$clone.git\"; for id in $*; do if git cat-file -e \"\$id\"; then echo \"\$id\"; fi; done | git pack-objects --stdout --revs'"
    ;;
  *) exit 2 ;;
esac
