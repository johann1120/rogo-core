// Where a repository's clone and its worktrees live under SOURCE_ROOT, and how
// a developer's own worktree and branch are named. Pure path arithmetic: the
// git adapter, the deep-link builder and out-of-process tooling all derive the
// same layout from here instead of each re-deriving it and drifting.
//
// The shape is the one in `_plans/repo-managment/folder-structure.md`, beside
// the repo a person edits:
//
//   <root>/<customer>/<product>/_repos/<repo>/              the edit repo — never ours
//   <root>/<customer>/<product>/_repos/<repo>.git/          Rogo's clone of origin
//   <root>/<customer>/<product>/_repos/<repo>-worktrees/    one folder per CR
//     cr-<n>-<slug>/                                        Rogo's worktree
//     cr-<n>-<slug>-<dev>/                                  a person's worktree
//   <root>/<customer>/<product>/_<env>/<repo>/.env          the repo's env file for
//                                                           one environment — never
//                                                           in the clone
//
// `root` is SOURCE_ROOT, not DATA_DIR. The two are different axes and were
// conflated before: SOURCE_ROOT holds code, is shared between environments and
// is mounted per product (host path == container path, D9); DATA_DIR holds an
// environment's own runtime state (prompts, fixtures, seeds, preview keys) and
// is never shared. A clone under DATA_DIR made every environment re-clone the
// same repo and put source inside a data mount.

import path from 'node:path';

// Exported so out-of-process tooling (cr-capsule's worktree restore) lands a
// capsule's git bundle at exactly the path the running service expects,
// instead of re-deriving the layout and drifting from it.
// `repoRoot` is the repo's slug relative to SOURCE_ROOT — the stored
// `repository.clonePath` (e.g. `shyfox/rogo-mvp-test/_repos/rogo-mvp-test`), resolved
// from the repoId by the injected resolver. All on-disk paths hang off it.
//
// `<repoRoot>.git` is a sibling of the edit repo, not a child of it: the edit
// repo is the person's and Rogo never writes inside it (R3.1, R7.5).
export function barePath(sourceRoot: string, repoRoot: string): string {
  return path.join(sourceRoot, `${repoRoot}.git`);
}

export function worktreesRoot(sourceRoot: string, repoRoot: string): string {
  return path.join(sourceRoot, `${repoRoot}-worktrees`);
}

// `crKey` is `cr-<n>-<slug>`, composed by `core/deliverables/layout.ts` from the
// CR row and passed in. This module never builds it and never parses one back.
export function worktreePath(sourceRoot: string, repoRoot: string, crKey: string): string {
  return path.join(worktreesRoot(sourceRoot, repoRoot), crKey);
}

// The look-only copies of a CR worktree (codex-look-only-steps.md): one folder
// beside it, one copy per run under it. The dot keeps it apart from a dev
// worktree, whose account name takes none (`assertDevUser`).
export function lookOnlyCopiesPath(sourceRoot: string, repoRoot: string, crKey: string): string {
  return path.join(worktreesRoot(sourceRoot, repoRoot), `${crKey}.look-only`);
}

export function baseCheckoutPath(sourceRoot: string, repoRoot: string, crKey: string): string {
  return path.join(worktreesRoot(sourceRoot, repoRoot), `${crKey}.base`);
}

const COPY_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export function lookOnlyCopyPath(
  sourceRoot: string,
  repoRoot: string,
  crKey: string,
  copyId: string,
): string {
  if (!COPY_ID_RE.test(copyId)) {
    throw new Error(`invalid look-only copy id "${copyId}" — expected [A-Za-z0-9-]{1,64}`);
  }
  return path.join(lookOnlyCopiesPath(sourceRoot, repoRoot, crKey), copyId);
}

// The repo's own env file for one environment: `<product>/_<env>/<repo>/.env`.
// One folder per repo under each environment, because a product has several
// repos, and never in the clone, which is the person's (_plans/governed-repo-secrets.md).
// A CR's checks read `local`'s and Rogo copies it into the worktree at the
// repo's `envPath`. `null` for a clone that is not under a product's `_repos/`
// (the `repos/<id>` fallback of a row from before `clonePath`): it has no
// product folder to hold one.
export function repoEnvFile(sourceRoot: string, repoRoot: string, env: string): string | null {
  const repos = path.posix.dirname(repoRoot);
  if (path.posix.basename(repos) !== '_repos') return null;
  const product = path.posix.dirname(repos);
  return path.join(sourceRoot, product, `_${env}`, path.posix.basename(repoRoot), '.env');
}

// A DEVELOPER's worktree for a CR — the one a remote VS Code session opens.
// Deliberately a sibling of Rogo's `cr-<crId>`, never the same directory:
// `syncFromOrigin` fast-forwards Rogo's worktree and CR completion removes it
// with `--force`, either of which would move HEAD or delete uncommitted work
// under an open editor. See _plans/vscode-remote-sessions.md Phase 2.
export function devWorktreePath(
  sourceRoot: string,
  repoRoot: string,
  crKey: string,
  devUser: string,
): string {
  return path.join(worktreesRoot(sourceRoot, repoRoot), `${crKey}-${devUser}`);
}

// The dev's OWN branch, not the CR branch.
//
// The CR branch cannot be shared: git refuses to check one branch out in two
// worktrees, and `--force`-ing past that would re-create the exact hazard the
// separate worktree exists to avoid — `syncFromOrigin`'s `merge --ff-only`
// moves the shared ref, so Rogo would still be yanking HEAD out from under the
// dev's editor. A private branch at the same tip is what actually isolates them.
//
// It still delivers into the CR branch: the branch tracks the CR branch at origin
// and the dev pushes `HEAD:<CR branch>` (the dev worktree's `/rogo-verdict`
// says exactly that). Rogo reads the CR branch from origin as it always has, so
// the return path is unchanged, and two devs racing on one CR get an ordinary
// non-fast-forward rejection instead of silent corruption.
export function devBranch(crKey: string, devUser: string): string {
  return `dev/${devUser}/${crKey}`;
}

// A dev account name reaches git as a path segment, a branch name and (in
// Phase 4) a URI authority. Constrain it once, here, rather than trusting
// every call site: lowercase unix-ish account names only.
const DEV_USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

export function assertDevUser(devUser: string): void {
  if (!DEV_USER_RE.test(devUser)) {
    throw new Error(`invalid dev unix account "${devUser}" — expected [a-z_][a-z0-9_-]{0,31}`);
  }
}

// Who owns a worktree, recorded on it at creation as its git lock reason
// (`git worktree add --lock --reason`; box-disk-maintenance 5.6). A worktree
// path carries no stack — local and develop govern the same repository from
// one SOURCE_ROOT with independent CR numbers, so `cr-<n>-<slug>` can name a
// CR of either — and a lock reason is the one thing beside the tree that can
// say whose it is. The leftover reaper removes a worktree only when its lock
// reads exactly this for its own stack and CR; an unlocked tree, or one locked
// for anything else, is never its to remove.
export function worktreeOwnerReason(stack: string, crId: string): string {
  return `rogo:${stack}:${crId}`;
}

// The lock reason of a conversation's and an intake's read-only checkouts
// (_plans/chats-read-code.md 1.3; `_docs/environments.md`, "Ownership"): their
// release removes a checkout only when its lock reads exactly this for its own
// stack and id.
export function conversationOwnerReason(stack: string, conversationId: string): string {
  return `rogo:${stack}:conversation:${conversationId}`;
}

export function siblingsOwnerReason(stack: string, crId: string): string {
  return `rogo:${stack}:cr-siblings:${crId}`;
}

export function repositoryQuestionOwnerReason(stack: string, id: string): string {
  return `rogo:${stack}:repository-question:${id}`;
}

export function intakeOwnerReason(stack: string, intakeId: string): string {
  return `rogo:${stack}:cr-intake:${intakeId}`;
}
