#!/usr/bin/env bash
# Provision or offboard a developer on the Rogo box, for VS Code remote
# sessions (_plans/vscode-remote-sessions.md Phase 3).
#
# Six concerns, deliberately not conflated. This script owns the two that are
# unix-account-shaped (shell + git group) and TELLS you about the rest, because
# they live in systems it cannot reach:
#
#   network  → Tailscale ACL (see docs/ block printed by --acl)
#   shell    → this script
#   claude   → the dev runs `claude login` themselves; their token, their bill
#   git author  → the dev's own ~/.gitconfig (Rogo no longer pins Rogo Bot)
#   git push    → the dev's own SSH key on their GitHub account
#   mapping  → `pnpm dev:account map <userId> <account>` (DevUnixAccount row)
#
# Offboarding must undo ALL of them. `--offboard` prints the checklist.
#
#   sudo scripts/dev-account.sh --add <account>
#   sudo scripts/dev-account.sh --offboard <account>
#        scripts/dev-account.sh --acl
set -euo pipefail

GROUP=rogo-git
ACTION=""
ACCOUNT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --add)      ACTION=add; ACCOUNT="$2"; shift 2 ;;
    --offboard) ACTION=offboard; ACCOUNT="$2"; shift 2 ;;
    --acl)      ACTION=acl; shift ;;
    --group)    GROUP="$2"; shift 2 ;;
    -h|--help)  sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
say() { echo "→ $*"; }

print_acl() {
cat <<'ACL'
Tailscale ACL — network layer. Tailscale SSH over plain sshd on purpose: it
removes key distribution entirely and maps tailnet identity → unix user in the
ACL, which is exactly the network/shell split. Keep port 22 closed to the
internet; the tailnet is the only way in.

  "ssh": [
    {
      // "accept" is passwordless. Use "check" instead for a periodic re-auth
      // prompt on a box that can push to production repos.
      "action": "accept",
      "src":    ["group:rogo-devs"],
      "dst":    ["tag:rogo-box"],
      // The unix accounts a dev may become. NOT "root", and NOT a shared
      // account: per-user ~/.claude isolation is the reason this whole
      // feature exists, and one shared login collapses it.
      "users":  ["autogroup:nonroot"]
    }
  ]

Groups and tags alongside it:

  "groups": { "group:rogo-devs": ["alice@example.com", "bob@example.com"] },
  "tagOwners": { "tag:rogo-box": ["autogroup:admin"] }

Offboarding removes the address from group:rogo-devs. Do that FIRST — it is the
only step that instantly cuts access; the rest is cleanup.
ACL
}

case "$ACTION" in
  acl) print_acl; exit 0 ;;
  "")  die "nothing to do — pass --add, --offboard or --acl" ;;
esac

[[ "$(uname -s)" == "Linux" ]] || die "Linux only — run this on the Rogo box"
[[ "$(id -u)" -eq 0 ]] || die "run with sudo"
[[ "$ACCOUNT" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] \
  || die "invalid account name '$ACCOUNT' — expected [a-z_][a-z0-9_-]{0,31}"

if [[ "$ACTION" == "add" ]]; then
  getent group "$GROUP" >/dev/null \
    || die "group $GROUP missing — run scripts/provision-git-group.sh first"

  if id "$ACCOUNT" >/dev/null 2>&1; then
    say "user $ACCOUNT exists"
  else
    say "creating $ACCOUNT"
    useradd --create-home --shell /bin/bash "$ACCOUNT"
    passwd -l "$ACCOUNT"   # no password login; Tailscale SSH is the only door
  fi

  say "adding $ACCOUNT to $GROUP"
  usermod -aG "$GROUP" "$ACCOUNT"

  # Half of the ownership model — the other half is the api's ROGO_UMASK.
  # Without this the dev's own writes are group-read-only and the NEXT person
  # to touch the file is stuck.
  UMASK_LINE='umask 002'
  if ! grep -qxF "$UMASK_LINE" "/home/$ACCOUNT/.bashrc" 2>/dev/null; then
    say "setting umask 002 in /home/$ACCOUNT/.bashrc"
    echo "$UMASK_LINE" >> "/home/$ACCOUNT/.bashrc"
  fi

  # Shell on this box means read access to every bare clone under DATA_DIR and
  # to whatever the api container's env holds — GitHub App private key, DB
  # creds, CLAUDE_CODE_OAUTH_TOKEN. There is no user→tenant authz model in this
  # codebase to lean on. These are the floor, not a substitute for one.
  say "security posture"
  if getent group docker >/dev/null && id -nG "$ACCOUNT" | tr ' ' '\n' | grep -qx docker; then
    say "  removing $ACCOUNT from the docker group (docker group == root)"
    gpasswd -d "$ACCOUNT" docker
  else
    say "  ✓ not in the docker group"
  fi
  for f in .env .env.local; do
    if [[ -f "$f" ]]; then
      say "  chmod 640 $f"
      chmod 640 "$f"
    fi
  done

  cat <<MSG

✓ $ACCOUNT provisioned. Remaining steps, none of which this script can do:

  1. Tailnet   — add them to group:rogo-devs (\`$0 --acl\`)
  2. Mapping   — pnpm dev:account map <rogo-user-id> $ACCOUNT
                 No mapping ⇒ no "Open in VS Code" link. That is the intended
                 failure: a guessed account would point them at someone else's
                 home directory.
  3. Claude    — THEY run \`claude login\` once, in their own session. Their
                 token lands in /home/$ACCOUNT/.claude and bills their own
                 subscription. Do not hand them Rogo's credential; the headless
                 pipeline agents keep using that from the api container's env
                 and the two must not be merged.
  4. GitHub    — their own SSH key on their own GitHub account. Dev worktrees
                 push over SSH as them; Rogo's installation token is not
                 theirs to use and is no longer on disk.

Group membership applies at NEXT login. An open session keeps its old groups.
MSG
fi

if [[ "$ACTION" == "offboard" ]]; then
  id "$ACCOUNT" >/dev/null 2>&1 || say "user $ACCOUNT does not exist (continuing)"

  cat <<MSG
Offboarding $ACCOUNT. Order matters — cut access first, clean up after.

  [ ] 1. Tailnet: remove them from group:rogo-devs.
         THE ONLY STEP THAT ACTUALLY CUTS ACCESS. Do it before anything else.
  [ ] 2. GitHub: remove their repo access / deploy keys.
MSG

  if id "$ACCOUNT" >/dev/null 2>&1; then
    say "3. revoking the Claude token in /home/$ACCOUNT/.claude"
    rm -rf "/home/$ACCOUNT/.claude"
    say "4. locking the account"
    usermod -L -s /usr/sbin/nologin "$ACCOUNT"
  fi

  cat <<MSG

  [ ] 5. pnpm dev:account unmap <rogo-user-id>   (drops the DevUnixAccount row)
  [ ] 6. Their dev worktrees: \`ls /data/rogo/*/*/worktrees/*-$ACCOUNT\`.
         Check each for UNPUSHED work before deleting — Rogo's own reaper
         refuses to remove one with commits that never reached origin, and so
         should you.

The account is LOCKED, not deleted: its home directory may hold the only copy
of work in progress. Delete it deliberately, later, once 6 is settled:
  sudo userdel -r $ACCOUNT
MSG
fi
