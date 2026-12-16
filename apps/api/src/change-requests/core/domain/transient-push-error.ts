// In core (moved from infrastructure/git/transientPushError.ts, which re-exports it and retries
// on it) so the failure classification reads the same list
// (_plans/change-request-agent-interface.md, 3.2).
//
// Whether a failed `git push` is worth trying again (failures-always-visible
// 1.5). Prod, 2026-10-08: CR-1's design-review push hit a TLS drop and the
// whole CR parked on a hiccup a second attempt would have absorbed.
//
// A dropped connection — a TLS handshake, a reset, a timeout, a name that did
// not resolve — is retried. A rejection — non-fast-forward, a refused lease,
// auth — never is: the same push gets the same answer. Rejections are checked
// first, so a message carrying both reads as the rejection — except a lost
// race on the remote's ref lock or GitHub's commit_refs transaction (below).
//
// Two pushes of one branch can start together: runs of one gate round deliver
// side by side, and a panel's members push behind the round's other commits
// (_plans/review-panels.md 4.6, e2e 2026-10-10). The remote updates the ref by
// compare-and-swap, so the push that loses reads `[remote rejected] … cannot
// lock ref '…': is at <sha> but expected <sha>` while the ref already moved —
// usually to a commit that holds its own. A second try fast-forwards or finds
// the branch up to date; a real non-fast-forward still reads as a rejection.
const REF_LOCK_RACES: readonly RegExp[] = [
  /cannot lock ref '[^']*': is at [0-9a-f]+ but expected/i,
];

const REJECTIONS: readonly RegExp[] = [
  /\[rejected\]/i,
  /\[remote rejected\]/i,
  /non-fast-forward/i,
  /stale info/i,
  /authentication failed/i,
  /permission denied/i,
  /\b403\b/,
  /could not read username/i,
  /repository not found/i,
];

const TRANSIENT: readonly RegExp[] = [
  /gnutls_handshake\(\) failed/i,
  /ssl_connect/i,
  /ssl_error_syscall/i,
  /openssl ssl_read/i,
  /tls connection was non-properly terminated/i,
  /connection reset by peer/i,
  /connection timed out/i,
  /operation timed out/i,
  /could not resolve host/i,
  /failed to connect to/i,
  /rpc failed; curl/i,
  /the remote end hung up unexpectedly/i,
  /early eof/i,
  // The GitHub App token a push is given is minted over HTTP first (`authedRemote`): Node's
  // fetch (undici, under Octokit) says a dropped connection in its own words. CR-15, prod
  // 2026-11-04: `Connect Timeout Error (attempted address: api.github.com:443, timeout: 10000ms)`.
  /connect timeout error/i,
  /headers timeout error/i,
  /body timeout error/i,
  /\bfetch failed\b/i,
  /socket hang up/i,
  /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH)\b/,
];

export function isTransientPushError(message: string): boolean {
  if (/\bfatal error in commit_refs\b/i.test(message)) return true;
  if (REF_LOCK_RACES.some((pattern) => pattern.test(message))) return true;
  if (REJECTIONS.some((pattern) => pattern.test(message))) return false;
  return TRANSIENT.some((pattern) => pattern.test(message));
}
