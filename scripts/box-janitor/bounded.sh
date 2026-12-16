# shellcheck shell=bash
# bounded — run a command for at most N seconds. Sourced, never run: the one definition for the
# host scripts that must not hang on a dead daemon or a stale network mount
# (scripts/box-janitor/rogo-host-check and scripts/storage/rogo-storage-check).
#
#   . "$(dirname "$SELF")/bounded.sh"      # SELF: the sourcing script's resolved path
#   bounded <secs> <command> [args…]
#
# macOS ships no `timeout`, but it ships perl: the command runs in its own process group, and on
# expiry the whole group is killed (the docker CLI runs buildx as a child plugin, and a stat on a
# stale SMB mount can sit in the kernel — neither may outlive it). A `bounded` killed itself (an
# outer `bounded` timing out around a script that runs this one) takes its command's group with
# it: the command runs in a group of its own, which the outer kill does not reach. Its stdin is
# closed. Exit: 124
# on a timeout, like GNU timeout; 127 when the command cannot be run; otherwise the command's own
# status. The command is found on PATH, so a test's stub folder on PATH replaces it.

bounded() {
  local secs="$1"; shift
  perl -e '
    my $t = shift;
    my $pid = fork;
    die "fork: $!\n" unless defined $pid;
    if ($pid == 0) { setpgrp(0, 0); exec { $ARGV[0] } @ARGV; exit 127; }
    $SIG{ALRM} = sub { kill "TERM", -$pid; sleep 1; kill "KILL", -$pid; waitpid($pid, 0); exit 124; };
    $SIG{$_} = sub { kill "KILL", -$pid; waitpid($pid, 0); exit 143; } for qw(TERM INT HUP);
    alarm $t;
    waitpid($pid, 0);
    exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
  ' "$secs" "$@" </dev/null
}
