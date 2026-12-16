// A repository's git settings — `repository.settings.git` (untyped JSON, read defensively):
//
//   { "authorName": "Johann", "authorEmail": "johann@example.com", "crBranchPrefix": "johann" }
//
// - `authorName` / `authorEmail`: who Rogo's commits on this repo are by — author AND committer —
//   in place of Rogo Bot. Both or neither; one alone, or a value git cannot carry, is ignored.
// - `crBranchPrefix`: the folder a CR branch is cut under, `<prefix>/cr-<n>-<slug>`; `feature`
//   when unset or not a valid ref path.
//
// The branch a CR merges into is the repository's `defaultBranch` column, not a setting here.
// The one reader: the git adapter (identity) and the CR branch's minting (prefix) both read here.

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

export interface RepoGitSettings {
  // null: the repository names no identity, and Rogo Bot commits.
  readonly author: GitIdentity | null;
  readonly crBranchPrefix: string;
}

export const ROGO_BOT_IDENTITY: GitIdentity = { name: 'Rogo Bot', email: 'rogo-bot@example.com' };
export const DEFAULT_CR_BRANCH_PREFIX = 'feature';

// A ref path git accepts: segments of letters, digits, `.`, `_`, `-`, not starting with `.` or
// `-`, no `..`, no segment ending `.lock`.
const SEGMENT = /^\w[\w.-]*$/;
export function validRefPath(value: string, max = 100): boolean {
  if (value.length === 0 || value.length > max || value.includes('..')) return false;
  return value.split('/').every((s) => SEGMENT.test(s) && !s.endsWith('.lock') && !s.endsWith('.'));
}

// What `git -c user.name=` / `user.email=` can carry: no angle brackets, no newline.
const UNSAFE = /[<>\n\r]/;
export function identityOf(name: unknown, email: unknown): GitIdentity | null {
  if (typeof name !== 'string' || typeof email !== 'string') return null;
  const n = name.trim();
  const e = email.trim();
  if (n === '' || UNSAFE.test(n) || UNSAFE.test(e) || !/^[^@\s]+@[^@\s]+$/.test(e)) return null;
  return { name: n, email: e };
}

export function readRepoGitSettings(
  settings: Record<string, unknown> | null | undefined,
): RepoGitSettings {
  const raw = settings?.['git'];
  const obj = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const prefix = typeof obj['crBranchPrefix'] === 'string' ? obj['crBranchPrefix'].trim() : '';
  return {
    author: identityOf(obj['authorName'], obj['authorEmail']),
    crBranchPrefix: validRefPath(prefix) ? prefix : DEFAULT_CR_BRANCH_PREFIX,
  };
}
