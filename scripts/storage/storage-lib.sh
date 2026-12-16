# shellcheck shell=bash
# storage-lib — what rogo-storage-check and the host check's `storage` check share: which env file names the storage root, its keys read by name, and the box's mount table.
# Sourced, never run. Read README.md beside this file first.
#
# The env file is never sourced (R14): it is the environment's env AND its secrets, mode 600, and
# these scripts need two keys out of it. `storage_env_key` greps one key by name.
#
# The functions that touch a mount (`storage_mount_table`) need `bounded` (scripts/box-janitor/
# bounded.sh) sourced first, and STORAGE_TIMEOUT set.

# `<product>/_repos/<repo>-<env>/scripts/<folder>/<script>` → `<product>/_<env>/.env`, the same
# derivation as the host check's state folder: a checkout without an `-<env>` suffix is the edit
# clone, which is local's. Fails (prints nothing) when the script is not in that layout; the
# caller then needs ROGO_STORAGE_ENV_FILE. The file itself may not exist — the caller says so.
storage_env_file() {  # storage_env_file <the calling script's resolved path>
  local checkout repos product name env
  checkout="$(cd "$(dirname "$1")/../.." 2>/dev/null && pwd)" || return 1
  repos="$(dirname "$checkout")"
  [ "$(basename "$repos")" = "_repos" ] || return 1
  product="$(dirname "$repos")"
  name="$(basename "$checkout")"
  case "$name" in
    *-prod)    env=prod ;;
    *-develop) env=develop ;;
    *)         env=local ;;
  esac
  printf '%s' "$product/_$env/.env"
}

# One key out of the env file, by name; the last occurrence wins, as compose's does. An optional
# `export `, surrounding quotes and a CR are dropped, and an unquoted value loses a ` # comment`.
# A missing file or key is an empty string, never a failure.
storage_env_key() {  # storage_env_key <file> <NAME>
  local v=""
  [ -f "$1" ] || return 0
  v="$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}$2=//p" "$1" 2>/dev/null | tail -n 1)"
  v="${v%$'\r'}"
  case "$v" in
    \"*\") v="${v#\"}"; v="${v%\"}" ;;
    \'*\') v="${v#\'}"; v="${v%\'}" ;;
    *)     v="${v%%[[:space:]]#*}"
           while [ "${v%[[:space:]]}" != "$v" ]; do v="${v%[[:space:]]}"; done ;;
  esac
  printf '%s' "$v"
}

# `<customer>/<product>/_<env>` — the box's own folder under `<root>/rogo/`, read off the env
# file's path (`$SOURCE_ROOT/<customer>/<product>/_<env>/.env`). Fails when the env file's folder
# is not an `_<env>` folder.
storage_box_folder() {  # storage_box_folder <env file>
  local envdir product customer
  envdir="$(cd "$(dirname "$1")" 2>/dev/null && pwd)" || return 1
  case "$(basename "$envdir")" in _?*) ;; *) return 1 ;; esac
  product="$(dirname "$envdir")"
  customer="$(dirname "$product")"
  printf '%s/%s/%s' "$(basename "$customer")" "$(basename "$product")" "$(basename "$envdir")"
}

# The mount table, as `mount` prints it on macOS: `<source> on <path> (<type>, <option>, …)`.
# Bounded like every other call that can meet a stale network mount.
storage_mount_table() {  # storage_mount_table <out file>
  bounded "$STORAGE_TIMEOUT" mount >"$1" 2>/dev/null
}

# The deepest mount holding <path>, from a table `storage_mount_table` wrote:
# `<type>\t<local|network>\t<source>\t<mount point>`. Nothing when no line holds it. `local` is
# the option macOS prints on a volume of this Mac, never on smbfs/nfs/afpfs.
storage_mount_entry() {  # storage_mount_entry <path> <table file>
  awk -v p="$1" '
    {
      i = index($0, " on "); if (!i) next
      src = substr($0, 1, i - 1); rest = substr($0, i + 4)
      if (!match(rest, / \([^()]*\)$/)) next
      mp = substr(rest, 1, RSTART - 1); opts = substr(rest, RSTART + 2, RLENGTH - 3)
      n = split(opts, o, ", *"); type = o[1]; where = "network"
      for (k = 2; k <= n; k++) if (o[k] == "local") where = "local"
      if (mp == p || mp == "/" || index(p, mp "/") == 1) {
        if (length(mp) > best) { best = length(mp); out = type "\t" where "\t" src "\t" mp }
      }
    }
    END { if (out != "") print out }
  ' "$2"
}

# `//user@10.77.0.2/rogo` → `10.77.0.2`, lower-cased (a host name is not case-sensitive).
storage_source_address() {  # storage_source_address <source>
  local a="${1#//}"
  a="${a#*@}"
  a="${a%%/*}"
  printf '%s' "$a" | tr '[:upper:]' '[:lower:]'
}

# Which link an address is: `thunderbolt` (ROGO_STORAGE_SERVER_TB), else `unknown`. Reads
# STORAGE_TB.
storage_link_of() {  # storage_link_of <address>
  local a tb
  a="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  tb="$(printf '%s' "${STORAGE_TB:-}" | tr '[:upper:]' '[:lower:]')"
  if [ -n "$tb" ] && [ "$a" = "$tb" ]; then printf 'thunderbolt'
  else printf 'unknown'
  fi
}
