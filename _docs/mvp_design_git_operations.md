# Rogo MVP v1 — Git Operations Design

**Version**: 0.1  
**Date**: April 2, 2026

---

## 1. Git Architecture

Rogo uses a **bare clone + worktree** architecture. Each registered repository gets a single bare clone on the server. Each change request gets its own isolated worktree with a dedicated feature branch.

### Why Bare Clones

A bare clone has no working directory — it is just the `.git` database. Worktrees are lightweight checkouts from that database. This gives us:

- **Isolation**: Each CR works in its own directory; no shared working state
- **Efficiency**: One network clone, many local checkouts — no duplicate `.git` data
- **Safety**: Worktrees cannot corrupt each other; a crash in one leaves others intact
- **Clean lifecycle**: Creating and removing worktrees is fast and atomic

### Directory Structure

All git data lives under a configurable `DATA_DIR` (from environment, e.g., `/data/rogo`).

```
{DATA_DIR}/
└── repos/
    └── {repoId}/
        ├── bare/                        # Bare clone of the remote repository
        │   ├── HEAD
        │   ├── config
        │   ├── objects/
        │   ├── refs/
        │   └── ...
        └── worktrees/
            └── cr-{crId}/               # One worktree per active CR
                ├── .git                  # File pointing back to bare repo
                ├── _docs/
                │   └── change-requests/
                │       └── CR-{number}-{slug}/
                │           ├── requirements.md
                │           ├── design.md
                │           └── plan.md
                ├── src/
                └── ...                   # Full working tree
```

Path conventions (constants):

```typescript
const BARE_PATH   = (repoId: string) => `${DATA_DIR}/repos/${repoId}/bare`;
const WORKTREE_PATH = (repoId: string, crId: string) => `${DATA_DIR}/repos/${repoId}/worktrees/cr-${crId}`;
const CR_DOC_DIR  = (crNumber: number, slug: string) => `_docs/change-requests/CR-${crNumber}-${slug}`;
```

### Lifecycle

```
1. Repository registered     → cloneRepository()    → bare clone created
2. CR submitted              → createWorktree()      → worktree + feature branch
3. Agents work               → file read/write       → changes in worktree
4. Phase completes           → commitChanges()        → commit to feature branch
5. Phase pushed              → pushBranch()           → remote updated
6. All phases done           → mergeBranch()          → feature → develop
7. PR created                → createPullRequest()    → GitHub PR opened
8. CR completed/cancelled    → removeWorktree()       → worktree deleted
```

---

## 2. IGitService Interface

All consumers depend on this interface, never on the implementation. This is the primary abstraction for git operations.

```typescript
/**
 * Core git operations interface.
 * Consumers depend on this — not on simple-git, Octokit, or filesystem directly.
 */
interface IGitService {
  /**
   * Clone a repository as a bare clone.
   * Idempotent — if the bare clone already exists, fetches latest instead.
   */
  cloneRepository(repoUrl: string, repoId: string): Promise<void>;

  /**
   * Create an isolated worktree for a change request.
   * Creates a feature branch from baseBranch and checks it out in the worktree.
   */
  createWorktree(repoId: string, crId: string, baseBranch: string): Promise<WorktreeInfo>;

  /**
   * Remove a worktree and optionally its feature branch.
   * Safe to call if worktree does not exist (idempotent).
   */
  removeWorktree(repoId: string, crId: string): Promise<void>;

  /**
   * Stage all changes in the worktree and commit with the given message.
   */
  commitChanges(worktreePath: string, message: string): Promise<CommitResult>;

  /**
   * Push a branch to the remote.
   */
  pushBranch(repoId: string, branch: string): Promise<void>;

  /**
   * Merge source branch into target branch.
   * Returns conflict information if merge fails.
   */
  mergeBranch(repoId: string, source: string, target: string): Promise<MergeResult>;

  /**
   * Create a pull request on the remote hosting platform.
   */
  createPullRequest(repoId: string, params: PRParams): Promise<PRResult>;

  /**
   * Fetch latest refs from remote into the bare clone.
   */
  fetchLatest(repoId: string): Promise<void>;

  /**
   * Get the current status of a worktree (changed files, branch, etc.).
   */
  getWorktreeStatus(worktreePath: string): Promise<WorktreeStatus>;
}
```

### Supporting Types

```typescript
interface WorktreeInfo {
  /** Absolute path to the worktree root */
  path: string;
  /** Feature branch name — `feature/cr-<n>-<slug>` (e.g., "feature/cr-42-add-login-throttling"),
   *  minted once at CR creation and recorded on the row; readers never recompute it */
  branch: string;
  /** Base branch it was created from */
  baseBranch: string;
}

interface CommitResult {
  /** Full SHA of the new commit */
  sha: string;
  /** The commit message used */
  message: string;
  /** Number of files changed */
  filesChanged: number;
  /** Total lines added */
  linesAdded: number;
  /** Total lines deleted */
  linesDeleted: number;
}

interface MergeResult {
  success: boolean;
  /** Merge commit SHA (if successful) */
  commitSha?: string;
  /** Conflicting file paths (if failed) */
  conflicts?: string[];
}

interface PRParams {
  /** Source branch (feature branch) */
  sourceBranch: string;
  /** Target branch (e.g., "develop") */
  targetBranch: string;
  /** PR title */
  title: string;
  /** PR body / description (Markdown) */
  body: string;
}

interface PRResult {
  /** PR number on the hosting platform */
  number: number;
  /** Full URL to the PR */
  url: string;
  /** Platform-specific PR ID */
  id: string;
}

interface WorktreeStatus {
  branch: string;
  clean: boolean;
  staged: string[];
  modified: string[];
  untracked: string[];
}
```

---

## 3. GitHub App Authentication

### Architecture

Authentication is abstracted behind `IGitAuthProvider` so GitLab (or other providers) can be added later without changing any consumer.

```typescript
/**
 * Provides authenticated clients for git hosting platforms.
 * Implementations handle token acquisition, caching, and refresh.
 */
interface IGitAuthProvider {
  /**
   * Get an authenticated Octokit-compatible REST client.
   * The provider handles token refresh transparently.
   */
  getClient(): Promise<AuthenticatedGitClient>;

  /**
   * Get a short-lived token for git CLI operations (clone, push, fetch).
   * Used to build authenticated URLs for simple-git.
   */
  getToken(): Promise<string>;

  /**
   * Build an authenticated clone URL for a repository.
   */
  getAuthenticatedUrl(repoUrl: string): Promise<string>;
}

/**
 * Authenticated client that can make API calls to the hosting platform.
 * Wraps Octokit for GitHub, wraps Gitbeaker for GitLab (future).
 */
interface AuthenticatedGitClient {
  createPullRequest(params: {
    owner: string;
    repo: string;
    title: string;
    body: string;
    head: string;
    base: string;
  }): Promise<{ number: number; url: string; id: number }>;

  mergePullRequest(params: {
    owner: string;
    repo: string;
    pullNumber: number;
    mergeMethod?: 'merge' | 'squash' | 'rebase';
  }): Promise<{ sha: string }>;
}
```

### GitHub App Implementation

GitHub App authentication uses a private key to generate short-lived installation tokens. These tokens expire after 1 hour and must be refreshed.

```typescript
class GitHubAppAuthProvider implements IGitAuthProvider {
  private octokit: Octokit | null = null;
  private installationToken: string | null = null;
  private tokenExpiresAt: Date | null = null;

  constructor(
    private readonly appId: string,
    private readonly privateKey: string,
    private readonly installationId: string,
  ) {}

  async getClient(): Promise<AuthenticatedGitClient> {
    const token = await this.getToken();
    const octokit = new Octokit({ auth: token });
    return new GitHubClient(octokit);
  }

  async getToken(): Promise<string> {
    if (this.installationToken && this.tokenExpiresAt && this.tokenExpiresAt > new Date()) {
      return this.installationToken;
    }
    return this.refreshToken();
  }

  async getAuthenticatedUrl(repoUrl: string): Promise<string> {
    const token = await this.getToken();
    const url = new URL(repoUrl.replace('git@github.com:', 'https://github.com/'));
    url.username = 'x-access-token';
    url.password = token;
    return url.toString();
  }

  private async refreshToken(): Promise<string> {
    const jwt = this.generateJWT();
    const appOctokit = new Octokit({ auth: jwt });

    const { data } = await appOctokit.apps.createInstallationAccessToken({
      installation_id: Number(this.installationId),
    });

    this.installationToken = data.token;
    // Refresh 5 minutes before expiry to avoid race conditions
    this.tokenExpiresAt = new Date(new Date(data.expires_at).getTime() - 5 * 60 * 1000);

    return data.token;
  }

  private generateJWT(): string {
    // Use jsonwebtoken to create a JWT signed with the App's private key
    // Payload: iss = appId, iat = now - 60s, exp = now + 10m
    return jwt.sign(
      { iss: this.appId },
      this.privateKey,
      { algorithm: 'RS256', expiresIn: '10m' },
    );
  }
}
```

### Environment Configuration

```bash
# .env — never committed
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY_PATH=/etc/rogo/github-app.pem
GITHUB_APP_INSTALLATION_ID=78901234

# DATA_DIR for git storage
DATA_DIR=/data/rogo
```

These values are read at startup and injected into the auth provider via the DI container. They never touch the database.

---

## 4. Worktree Management

### Creating a Worktree

When a user submits requirements for a CR, the system creates an isolated worktree with a feature branch.

```typescript
class GitService implements IGitService {
  constructor(
    private readonly authProvider: IGitAuthProvider,
    private readonly logger: ILogger,
    private readonly dataDir: string,
  ) {}

  // `branch` is minted by the caller (`crBranch(crNumber, slug)` →
  // `feature/cr-<n>-<slug>`) and recorded on the CR row; the adapter never
  // composes a name. The worktree DIRECTORY stays keyed by the uuid.
  async createWorktree(
    repoId: string,
    crId: string,
    branch: string,
    baseBranch: string,
  ): Promise<WorktreeInfo> {
    const barePath = BARE_PATH(repoId);
    const worktreePath = WORKTREE_PATH(repoId, crId);

    // Fetch latest before branching
    await this.fetchLatest(repoId);

    const git = simpleGit(barePath);

    // Create worktree with new branch from the base
    await git.raw([
      'worktree', 'add',
      worktreePath,
      '-b', branch,
      `origin/${baseBranch}`,
    ]);

    // Configure committer identity in the worktree
    const wtGit = simpleGit(worktreePath);
    await wtGit.addConfig('user.name', 'Rogo System');
    await wtGit.addConfig('user.email', 'rogo@system.local');

    this.logger.info('Worktree created', { repoId, crId, branch, worktreePath });

    return { path: worktreePath, branch, baseBranch };
  }
}
```

### CR Document Directory

All agent-produced content for a CR lives in a well-known directory within the worktree. It is **never committed** (`_plans/cr-lands-as-one-commit.md`): every file is a revision in Rogo's store first, written into the worktree for the agents of later steps to read, git-ignored through `<bare>/info/exclude`, and kept out of every commit by the git adapter (`commitAll` drops and unstages `_rogo/change-requests/`; `squashMerge` lands the target's copy of it). Where git no longer restores it — a redo's reset, a restart, a seed, a person's dev worktree — it is written whole from the store (`ICrFolderExport.materialize`). A step is done by its store revision, never by a commit. (The path below is the original sketch; today's is `_rogo/change-requests/CR-<n>-<slug>/`, `core/deliverables/layout.ts`.)

```
_docs/change-requests/CR-{number}-{slug}/
├── requirements.md    # Written by user (during requirements phase)
├── design.md          # Written by solution_architect agent
├── plan.md            # Written by release_planner agent
└── files/             # The request's attached files, a zip unpacked into its own folder
```

The path is deterministic:

```typescript
function crDocDir(crNumber: number, slug: string): string {
  return `_docs/change-requests/CR-${crNumber}-${slug}`;
}

function crDocPath(crNumber: number, slug: string, fileName: string): string {
  return path.join(crDocDir(crNumber, slug), fileName);
}
```

### Worktree Cleanup

Worktrees are removed when a CR completes, is cancelled, or fails permanently. Cleanup removes both the worktree directory and the local feature branch reference.

```typescript
// `branch` is the CR's recorded `featureBranchName`; null when creation
// failed before a branch existed (then only the directory goes).
async removeWorktree(repoId: string, crId: string, branch: string | null): Promise<void> {
  const barePath = BARE_PATH(repoId);
  const worktreePath = WORKTREE_PATH(repoId, crId);

  const git = simpleGit(barePath);

  try {
    // Remove the worktree (--force handles uncommitted changes)
    await git.raw(['worktree', 'remove', worktreePath, '--force']);
  } catch (err) {
    // Worktree may already be gone (idempotent)
    if (!isWorktreeNotFoundError(err)) throw err;
  }

  try {
    // Remove the local branch reference from the bare repo
    await git.raw(['branch', '-D', branch]);
  } catch (err) {
    // Branch may already be gone
    if (!isBranchNotFoundError(err)) throw err;
  }

  this.logger.info('Worktree removed', { repoId, crId, branch });
}
```

### Worktree Lifecycle Summary

| CR State | Worktree Action |
|----------|----------------|
| `draft` | No worktree yet |
| `requirements` (user submits) | `createWorktree()` |
| `design` through `final_review` | Worktree active, agents read/write |
| `completed` | `removeWorktree()` after merge |
| `cancelled` | `removeWorktree()` (no merge) |
| `failed` | `removeWorktree()` (no merge) |

---

## 5. Git Flow Implementation

### Branch Strategy

```
main          ●───────────────────────────────────●  (production, manual releases)
               \                                 /
develop        ●───●───●───────────●───●───●───●    (integration)
                    \             /
feature/cr-N-slug   ●───●───●───●                    (one per CR)
                    │   │   │   │
                    │   │   │   └── Phase 3 commit
                    │   │   └────── Phase 2 commit
                    │   └────────── Phase 1 commit
                    └────────────── Initial (requirements.md)
```

### Rules

1. **A CR branch is cut from its target** — the repository's `defaultBranch` (`develop` unless the
   repository says otherwise, e.g. `feature/lloyds-develop`), copied to the CR as `targetBranch`.
2. **A CR branch lands on that target** — never directly on `main`.
3. **A CR branch is named `<prefix>/cr-<n>-<slug>`** — the prefix the repository's
   `settings.git.crBranchPrefix` (`feature` unless set; e.g. `johann` gives `johann/cr-6-…`). Minted
   once when the branch is cut; a CR keeps the name it was born with.
4. **One active CR per repository** for MVP v1. This eliminates merge conflicts entirely.
5. **Release management** (`develop` to `main`) is manual and out of scope for MVP v1.

### Keeping a branch on its target before the build

A CR branch takes its target in by git alone — a fast-forward when it is behind, else a merge
commit — and stops only on a merge that really conflicts. What the branch or the target changed is
never classified (an approval's kept records, `_rogo/decisions/*`, are commits of the branch too):

- **Before each doer ahead of the build** — the activities that declare `takesTargetFirst`
  (`design_triage`, `solution_architect`, `detailed_design`, `release_planner`) — the workflow asks
  `takeTargetFn` (`change-requests/core/pipeline/take-target.ts`), which brings the branch to
  `origin/<target>` — a fast-forward when it is behind, else a merge commit (an approval's kept
  records, `_rogo/decisions/*`, stay on it) — and records the new head and base. Nothing
  is pushed. A reviewer never declares it, so it judges the tree its doer delivered on.
- **At every phase boundary** the phase update (`early-update.ts`) does the same, whatever landed,
  so each phase builds on the latest target and pushes the branch. A conflict is stored as a base
  conflict (the branch's code kept) and holds the next phase until it is resolved.
- **It fails hard.** Git failing throws and the system activity's retry tries again; a branch that
  cannot take its target (no worktree, no target on origin, a merge that conflicts) parks the step with
  the reason (`base_unchecked`), and Resume asks again. A doer never runs on the old base.

### Merge Flow

> **Today: one squash commit.** A change request lands as exactly ONE commit on its target
> (`_plans/cr-lands-as-one-commit.md` Phase 2): `LocalGitIntegrator` runs
> `IGitService.squashMerge` (the bare's throwaway worktree, `merge --ff-only origin/<target>`,
> `merge --squash`, one commit with Rogo's committer and no hooks, then the target pushed);
> `GitHubIntegrator` merges the pull request with `mergeMethod: 'squash'`. Both take the message
> from `landingCommitMessage` (`[CR-N] <title>`, a line per phase that committed, the PR url) —
> its one owner, in core. Before landing, the closer commits what the target repository keeps of
> the CR's records (`_rogo/` outside the CR folder: decisions, known facts, a code map change); the
> CR folder lands as the target has it. Once landed, the closer deletes the CR branch on origin (a
> failure warns, never fails the close). After a squash the CR branch is not an ancestor of the
> target: readers name a landing by the closer's recorded `mergeSha`. The sketch below is the
> original `--no-ff` design, kept for its shape.

> **After the merge: the repository's own command.** A repository whose `_rogo/deploy.yaml` names
> `afterMerge` (argv) has it run once the closer has merged the change — never for a change that
> ended without merging, was cancelled or failed. The workflow calls `afterMergeFn` on its
> completed path, before the worktree is removed, behind the marker `after-merge-command`; the
> command runs in the CR's worktree, in the worker, with the file's `env` and `timeoutMs` and the
> CR facts a preview command gets (`runAfterMerge`, `IPreviewDeployer.afterMerge`). One attempt,
> at most 30 minutes. Its outcome is logged on the change request (`cr.after_merge.ran`,
> `cr.after_merge.failed` with the output as evidence, `cr.after_merge.not_run`) and never changes
> the change request's result: the change has landed.

When the final review passes:

```typescript
async mergeBranch(repoId: string, source: string, target: string): Promise<MergeResult> {
  const barePath = BARE_PATH(repoId);
  const git = simpleGit(barePath);

  await this.fetchLatest(repoId);

  // Create a temporary worktree for the merge operation
  const mergeTmpPath = `${this.dataDir}/repos/${repoId}/worktrees/_merge-tmp`;

  try {
    // Check out target branch in temporary worktree
    await git.raw(['worktree', 'add', mergeTmpPath, target]);
    const mergeGit = simpleGit(mergeTmpPath);
    await mergeGit.addConfig('user.name', 'Rogo System');
    await mergeGit.addConfig('user.email', 'rogo@system.local');

    // Merge source into target (no fast-forward — always create merge commit)
    await mergeGit.merge([source, '--no-ff', '-m', `Merge ${source} into ${target}`]);

    const log = await mergeGit.log({ maxCount: 1 });
    const commitSha = log.latest?.hash;

    // Push merged target branch
    const authUrl = await this.authProvider.getAuthenticatedUrl('');
    await mergeGit.push('origin', target);

    this.logger.info('Branch merged', { repoId, source, target, commitSha });

    return { success: true, commitSha };
  } catch (err) {
    if (isMergeConflict(err)) {
      // Abort and report
      const mergeGit = simpleGit(mergeTmpPath);
      await mergeGit.merge(['--abort']);
      return {
        success: false,
        conflicts: extractConflictPaths(err),
      };
    }
    throw err;
  } finally {
    // Always clean up the temporary merge worktree
    await git.raw(['worktree', 'remove', mergeTmpPath, '--force']).catch(() => {});
  }
}
```

---

## 6. Commit Strategy

### One Commit Per Phase

Each implementation phase produces exactly one commit on the feature branch. This keeps the history clean and traceable.

### Commit Message Format

```
[CR-{id}] Phase {n}: {description}
```

Examples:
```
[CR-42] Phase 1: Implement user authentication endpoints
[CR-42] Phase 2: Add unit tests for auth middleware
[CR-42] Phase 3: Update API documentation
```

There are no non-phase commits of Rogo's bookkeeping: the requirements, designs, plans and every
step record live in Rogo's store and never become a commit (`_plans/cr-lands-as-one-commit.md`).
The CR branch carries code commits only — the phase's (`phaseCommitMessage`, its description from
the plan under the subject, never a step key), the merge gate's fix (`[CR-42] Final fix`)
and what the target keeps of the records (`[CR-42] Design decisions and known facts`). The target
gets one commit when the change request lands (`landingCommitMessage`).

### Committer Identity

Rogo's commits on a repository — phase commits, kept records, merges into the CR worktree and the
one landing commit — are by the repository's own identity, author and committer both, from its
`settings.git` (`readRepoGitSettings`, `shared/core/domain/repo-git-settings.ts`):

```json
{ "git": { "authorName": "Johann", "authorEmail": "johann@shyfox.ai", "crBranchPrefix": "johann" } }
```

They are set on the Organisation page (a repository's *Git settings*: merge into, CR branch
folder, commit author name and email, merge approved change requests), or with
`PUT /api/repositories/:id/git` and the
`repo_git_set` tool — one owner, `organization/core/repository-git.ts`, which refuses a value git
cannot carry. With no identity there (or half of one, or one git cannot carry) it is `Rogo Bot
<rogo-bot@example.com>`. The identity rides on each command as `-c user.name=… -c user.email=…`,
never in repo config (a worktree of a bare clone shares the bare's config, so a write there would
become every worktree's identity, a developer's included). A UI action still records the acting
person with `--author`. The look-only copy's throwaway merge stays Rogo Bot.

### Git hooks never run for a commit Rogo authors

> **The contract.** A target repo's git hooks never run for any commit Rogo authors — the
> ones it makes itself and the ones it hands a session to run. The repo's checks run as
> `local_verification`, a step with a verdict a reviewer can read — not as a side effect
> of a `git` commit.

Every commit and merge Rogo makes carries `-c core.hooksPath=/dev/null` (`NO_HOOKS` in
`SimpleGitService.ts`, spread into the commit invocation in `doCommit` and the
`merge --squash` and its commit in `doSquashMerge`). `/dev/null` is not a value git knows: `/dev/null/pre-commit`
fails with `ENOTDIR`, so git treats every hook as absent. Linux and macOS only, which is
all Rogo runs on. simple-git refuses the flag as a vulnerability unless the instance opts
in (`unsafe.allowUnsafeHooksPath`), so the two commit-authoring instances carry that
opt-in — it lifts the refusal, it sets nothing.

**Why this is governance-visible, not an implementation detail.** A target repo owner who
installs a `pre-commit` hook expects it to gate what lands in their repo. It does — for
their own work and for anything a session runs off its own bat. It does not for Rogo's
step deliveries, which write machine bookkeeping under `_rogo/change-requests/**` that no
human authored. A repo's formatter hook failing on that bookkeeping does not produce a
review finding; it parks the step on an opaque hook dump, after the work succeeded.

**Why per-command `-c`, not repo config.** The same reason the committer identity uses it
(above): a worktree of a bare clone has no config of its own, so a `git config` write
lands in the bare's shared config and rules every worktree of that repo. `-c` outranks
repo config, so the override holds whatever the target repo's tooling wrote there —
husky's `prepare` writes `core.hooksPath=.husky/_` into that shared config during
`local_verification`'s install.

**Why not `--no-verify`.** It bypasses only `pre-commit` and `commit-msg`;
`prepare-commit-msg` and `post-commit` still run, so a repo with either still parks CRs.

**Why not on every git instance.** Hooks stay armed for clone, fetch, `worktree add` and
push. git-lfs ships `post-checkout` and `pre-push` hooks that are load-bearing: disarming
them would push commits whose objects never upload — silent data loss. Only the two
instances that author a commit carry the override. Consequence: a target repo's
`pre-push` hook can still fail `pushBranch`.

**The two conditions this trade-off rests on.** Both belong to the target repo owner:

1. **The repo's `local_verification` gate covers what its hooks covered.** Hooks off means
   a `pre-commit` formatter, or a gitleaks secret scan, no longer sees Rogo's commits.
   `local_verification` runs the repo's real gate and produces a readable verdict — but
   only if the repo's `settings.verification` commands (or its detected `lint` /
   `typecheck` / `test` scripts) actually run those checks.
2. **A CI formatter job now produces a red PR instead of a parked step.** Rogo's files are
   never format-checked before the PR. That is the intended trade: a red PR is a
   reviewable outcome, a parked step is not.

Plan: `_plans/target-repo-hooks-never-gate-rogos-commits.md`.

### Implementation

```typescript
async commitChanges(worktreePath: string, message: string): Promise<CommitResult> {
  const git = simpleGit(worktreePath);

  // Stage all changes
  await git.add('.');

  // Check there are staged changes
  const status = await git.status();
  if (status.staged.length === 0 && status.files.length === 0) {
    throw new GitOperationError('NO_CHANGES', 'No changes to commit');
  }

  // Commit
  await git.commit(message);

  // Get commit info
  const log = await git.log({ maxCount: 1 });
  const latest = log.latest;

  if (!latest) {
    throw new GitOperationError('COMMIT_FAILED', 'Commit succeeded but could not read log');
  }

  // Get diff stats
  const diffStat = await git.diffSummary(['HEAD~1', 'HEAD']);

  return {
    sha: latest.hash,
    message,
    filesChanged: diffStat.files.length,
    linesAdded: diffStat.insertions,
    linesDeleted: diffStat.deletions,
  };
}
```

---

## 7. File Operations

File I/O in worktrees is separated from git operations. `IFileService` handles reading and writing files; `IGitService` handles commits, branches, and pushes.

### IFileService Interface

```typescript
/**
 * File I/O operations within a worktree.
 * All paths are relative to the worktree root.
 */
interface IFileService {
  /**
   * Write content to a file in the worktree.
   * Creates parent directories if they do not exist.
   */
  writeFile(worktreePath: string, relativePath: string, content: string): Promise<void>;

  /**
   * Read a file from the worktree.
   * Throws FileNotFoundError if the file does not exist.
   */
  readFile(worktreePath: string, relativePath: string): Promise<string>;

  /**
   * Check if a file exists in the worktree.
   */
  fileExists(worktreePath: string, relativePath: string): Promise<boolean>;

  /**
   * List files in a directory within the worktree.
   */
  listFiles(worktreePath: string, relativeDir: string): Promise<string[]>;

  /**
   * Create a directory (and parents) within the worktree.
   */
  ensureDir(worktreePath: string, relativeDir: string): Promise<void>;

  /**
   * Read a file, returning null if it does not exist (non-throwing variant).
   */
  readFileOrNull(worktreePath: string, relativePath: string): Promise<string | null>;
}
```

### Implementation

```typescript
class FileService implements IFileService {
  constructor(private readonly logger: ILogger) {}

  async writeFile(worktreePath: string, relativePath: string, content: string): Promise<void> {
    const fullPath = this.resolve(worktreePath, relativePath);
    this.validatePath(worktreePath, fullPath); // Prevent path traversal

    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content, 'utf-8');

    this.logger.debug('File written', { worktreePath, relativePath, bytes: content.length });
  }

  async readFile(worktreePath: string, relativePath: string): Promise<string> {
    const fullPath = this.resolve(worktreePath, relativePath);
    this.validatePath(worktreePath, fullPath);

    try {
      return await fs.readFile(fullPath, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new FileNotFoundError(relativePath);
      }
      throw err;
    }
  }

  async fileExists(worktreePath: string, relativePath: string): Promise<boolean> {
    const fullPath = this.resolve(worktreePath, relativePath);
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  async listFiles(worktreePath: string, relativeDir: string): Promise<string[]> {
    const fullPath = this.resolve(worktreePath, relativeDir);
    this.validatePath(worktreePath, fullPath);
    return fs.readdir(fullPath);
  }

  async ensureDir(worktreePath: string, relativeDir: string): Promise<void> {
    const fullPath = this.resolve(worktreePath, relativeDir);
    this.validatePath(worktreePath, fullPath);
    await fs.mkdir(fullPath, { recursive: true });
  }

  async readFileOrNull(worktreePath: string, relativePath: string): Promise<string | null> {
    try {
      return await this.readFile(worktreePath, relativePath);
    } catch (err) {
      if (err instanceof FileNotFoundError) return null;
      throw err;
    }
  }

  private resolve(worktreePath: string, relativePath: string): string {
    return path.resolve(worktreePath, relativePath);
  }

  /**
   * Prevent path traversal attacks — resolved path must be within worktree.
   */
  private validatePath(worktreePath: string, resolvedPath: string): void {
    const normalizedBase = path.resolve(worktreePath);
    const normalizedTarget = path.resolve(resolvedPath);
    if (!normalizedTarget.startsWith(normalizedBase)) {
      throw new GitOperationError('PATH_TRAVERSAL', `Path escapes worktree: ${resolvedPath}`);
    }
  }
}
```

### Usage by Agents

Agents receive the worktree path and use `IFileService` to read context and write output.

```typescript
// Solution architect reads requirements, writes design
const requirements = await fileService.readFile(worktreePath, crDocPath(crNumber, slug, 'requirements.md'));
// ... agent processes requirements ...
await fileService.writeFile(worktreePath, crDocPath(crNumber, slug, 'design.md'), designOutput);

// Release planner reads requirements + design, writes plan
const design = await fileService.readFile(worktreePath, crDocPath(crNumber, slug, 'design.md'));
// ... agent processes ...
await fileService.writeFile(worktreePath, crDocPath(crNumber, slug, 'plan.md'), planOutput);
```

---

## 8. Error Handling

### Error Type Hierarchy

All git-related errors extend a common base so callers can catch broadly or narrowly.

```typescript
/**
 * Base error for all git operations.
 */
class GitOperationError extends Error {
  constructor(
    public readonly code: GitErrorCode,
    message: string,
    public readonly cause?: Error,
  ) {
    super(message);
    this.name = 'GitOperationError';
  }
}

type GitErrorCode =
  | 'CLONE_FAILED'
  | 'CLONE_EXISTS'
  | 'WORKTREE_CREATE_FAILED'
  | 'WORKTREE_NOT_FOUND'
  | 'WORKTREE_REMOVE_FAILED'
  | 'BRANCH_NOT_FOUND'
  | 'MERGE_CONFLICT'
  | 'PUSH_FAILED'
  | 'PUSH_REJECTED'
  | 'AUTH_FAILED'
  | 'AUTH_TOKEN_EXPIRED'
  | 'NETWORK_ERROR'
  | 'NO_CHANGES'
  | 'COMMIT_FAILED'
  | 'PATH_TRAVERSAL'
  | 'REPO_NOT_FOUND';

/**
 * File-specific errors.
 */
class FileNotFoundError extends Error {
  constructor(public readonly filePath: string) {
    super(`File not found: ${filePath}`);
    this.name = 'FileNotFoundError';
  }
}
```

### Convenience Error Subclasses

For cases where callers need `instanceof` checks:

```typescript
class CloneError extends GitOperationError {
  constructor(message: string, cause?: Error) {
    super('CLONE_FAILED', message, cause);
  }
}

class WorktreeError extends GitOperationError {
  constructor(code: 'WORKTREE_CREATE_FAILED' | 'WORKTREE_NOT_FOUND' | 'WORKTREE_REMOVE_FAILED', message: string, cause?: Error) {
    super(code, message, cause);
  }
}

class MergeConflictError extends GitOperationError {
  constructor(
    public readonly conflicts: string[],
    cause?: Error,
  ) {
    super('MERGE_CONFLICT', `Merge conflict in ${conflicts.length} file(s): ${conflicts.join(', ')}`, cause);
  }
}

class PushError extends GitOperationError {
  constructor(message: string, cause?: Error) {
    super('PUSH_FAILED', message, cause);
  }
}

class AuthError extends GitOperationError {
  constructor(code: 'AUTH_FAILED' | 'AUTH_TOKEN_EXPIRED', message: string, cause?: Error) {
    super(code, message, cause);
  }
}
```

### Retry Strategy

Transient failures (network timeouts, temporary auth issues) are retried. Permanent failures (merge conflicts, missing repos) are not.

```typescript
const RETRY_CONFIG = {
  maxAttempts: 3,
  initialDelayMs: 1000,
  backoffMultiplier: 2,        // 1s, 2s, 4s
  maxDelayMs: 10_000,
  retryableCodes: new Set<GitErrorCode>([
    'NETWORK_ERROR',
    'AUTH_TOKEN_EXPIRED',
    'PUSH_FAILED',             // May be transient (network)
  ]),
  nonRetryableCodes: new Set<GitErrorCode>([
    'MERGE_CONFLICT',
    'REPO_NOT_FOUND',
    'PATH_TRAVERSAL',
    'NO_CHANGES',
    'CLONE_EXISTS',
  ]),
};

async function withRetry<T>(
  operation: () => Promise<T>,
  config: typeof RETRY_CONFIG,
  logger: ILogger,
): Promise<T> {
  let lastError: Error | undefined;
  let delay = config.initialDelayMs;

  for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err as Error;

      if (err instanceof GitOperationError && config.nonRetryableCodes.has(err.code)) {
        throw err; // Do not retry
      }

      if (attempt < config.maxAttempts) {
        logger.warn('Git operation failed, retrying', {
          attempt,
          maxAttempts: config.maxAttempts,
          delayMs: delay,
          error: lastError.message,
        });
        await sleep(delay);
        delay = Math.min(delay * config.backoffMultiplier, config.maxDelayMs);
      }
    }
  }

  throw lastError;
}
```

### Cleanup on Failure

If worktree creation partially succeeds (directory created but branch setup fails), the system cleans up:

```typescript
async createWorktree(repoId: string, crId: string, baseBranch: string): Promise<WorktreeInfo> {
  const worktreePath = WORKTREE_PATH(repoId, crId);

  try {
    // ... create worktree ...
    return { path: worktreePath, branch, baseBranch };
  } catch (err) {
    // Cleanup: remove partially created worktree
    this.logger.error('Worktree creation failed, cleaning up', { repoId, crId, error: (err as Error).message });
    await this.removeWorktree(repoId, crId).catch((cleanupErr) => {
      this.logger.error('Cleanup also failed', { repoId, crId, error: (cleanupErr as Error).message });
    });
    throw new WorktreeError('WORKTREE_CREATE_FAILED', `Failed to create worktree for CR ${crId}`, err as Error);
  }
}
```

---

## 9. SOLID Compliance Summary

### Single Responsibility (SRP)

| Class/Interface | Single Responsibility |
|----------------|----------------------|
| `GitService` | Git operations: clone, worktree, commit, push, merge |
| `FileService` | File I/O within worktrees |
| `GitHubAppAuthProvider` | GitHub App token acquisition and refresh |
| `GitHubClient` | GitHub API calls (PR creation, merge) |

Each has one reason to change. GitService does not handle auth. FileService does not handle git. AuthProvider does not handle file I/O.

### Open/Closed (OCP)

New git hosting providers are added by implementing `IGitAuthProvider` and `AuthenticatedGitClient`. The `GitService` itself does not need modification — it delegates platform-specific work through these interfaces.

```
IGitAuthProvider
├── GitHubAppAuthProvider   (implemented now)
└── GitLabAuthProvider      (future — no changes to GitService)
```

### Liskov Substitution (LSP)

All `IGitAuthProvider` implementations are fully substitutable. `GitService` works identically whether backed by GitHub or a future GitLab provider. The same applies to `IFileService` — a mock implementation can be swapped in for testing without any code changes.

### Interface Segregation (ISP)

Interfaces are small and focused:

- `IGitService` — git operations only
- `IFileService` — file I/O only
- `IGitAuthProvider` — authentication only
- `AuthenticatedGitClient` — platform API calls only

No interface forces a consumer to depend on methods it does not use.

### Dependency Inversion (DIP)

All consumers depend on interfaces, never on implementations:

```
Temporal Activities  →  IGitService      (not GitService)
Agents               →  IFileService     (not FileService, not fs)
GitService           →  IGitAuthProvider (not GitHubAppAuthProvider)
GitService           →  ILogger          (not console, not winston)
```

The DI container wires implementations at startup:

```typescript
// Composition root — wiring happens here, once
const authProvider: IGitAuthProvider = new GitHubAppAuthProvider(appId, privateKey, installationId);
const gitService: IGitService = new GitService(authProvider, logger, dataDir);
const fileService: IFileService = new FileService(logger);
```

---

## 10. Integration with Temporal Activities

Git operations are invoked as Temporal activities. Each activity is a thin wrapper that calls `IGitService` or `IFileService`.

```typescript
// Activities registered with Temporal worker
export function createGitActivities(gitService: IGitService, fileService: IFileService) {
  return {
    async cloneRepository(repoUrl: string, repoId: string): Promise<void> {
      await gitService.cloneRepository(repoUrl, repoId);
    },

    async createWorktree(repoId: string, crId: string, baseBranch: string): Promise<WorktreeInfo> {
      return gitService.createWorktree(repoId, crId, baseBranch);
    },

    async removeWorktree(repoId: string, crId: string): Promise<void> {
      await gitService.removeWorktree(repoId, crId);
    },

    async commitPhase(
      worktreePath: string,
      crId: string,
      phaseNumber: number,
      description: string,
    ): Promise<CommitResult> {
      const message = `[CR-${crId}] Phase ${phaseNumber}: ${description}`;
      return gitService.commitChanges(worktreePath, message);
    },

    async pushBranch(repoId: string, branch: string): Promise<void> {
      await gitService.pushBranch(repoId, branch);
    },

    async mergeToDevelop(repoId: string, featureBranch: string): Promise<MergeResult> {
      return gitService.mergeBranch(repoId, featureBranch, 'develop');
    },

    async createPullRequest(repoId: string, params: PRParams): Promise<PRResult> {
      return gitService.createPullRequest(repoId, params);
    },

    async writeFile(worktreePath: string, relativePath: string, content: string): Promise<void> {
      await fileService.writeFile(worktreePath, relativePath, content);
    },

    async readFile(worktreePath: string, relativePath: string): Promise<string> {
      return fileService.readFile(worktreePath, relativePath);
    },
  };
}
```

### Workflow Usage

```typescript
// Inside CR Workflow (Temporal)
const worktree = await activities.createWorktree(repoId, crId, 'develop');

// Write requirements
await activities.writeFile(worktree.path, crDocPath(crNumber, slug, 'requirements.md'), requirementsContent);
await activities.commitPhase(worktree.path, crId, 0, 'Add requirements document');
await activities.pushBranch(repoId, worktree.branch);

// ... design, planning, implementation phases ...

// After final review passes
const mergeResult = await activities.mergeToDevelop(repoId, worktree.branch);
if (!mergeResult.success) {
  // Handle conflict — block CR, notify user
}

await activities.createPullRequest(repoId, {
  sourceBranch: worktree.branch,
  targetBranch: 'develop',
  title: `[CR-${crId}] ${crTitle}`,
  body: prDescription,
});

await activities.removeWorktree(repoId, crId);
```

---

## 11. Testing Strategy

### Unit Tests

- Path construction functions (`BARE_PATH`, `WORKTREE_PATH`, `crDocPath`)
- Commit message formatting
- Path traversal validation in `FileService`
- Error classification (retryable vs non-retryable)
- Token expiry logic in `GitHubAppAuthProvider`

### Integration Tests

- Clone a test repository, create worktree, write files, commit, verify
- Create and remove worktrees (verify cleanup)
- Full lifecycle: clone, worktree, commit, push (against a local bare repo — no network needed)
- File service: write, read, list, path traversal rejection

### Mock Boundaries

- `IGitAuthProvider` is mocked in git service tests (no real GitHub tokens)
- `IGitService` and `IFileService` are mocked in Temporal activity tests
- `simple-git` can be tested against local bare repos without network access

---

## Appendix A: Command Reference

The underlying git commands that `GitService` executes via `simple-git`:

| Operation | Git Command |
|-----------|-------------|
| Bare clone | `git clone --bare <url> <path>` |
| Fetch | `git fetch origin` (in bare repo) |
| Create worktree | `git worktree add <path> -b <branch> origin/<base>` |
| Remove worktree | `git worktree remove <path> --force` |
| Stage all | `git add .` (in worktree) |
| Commit | `git commit -m "<message>"` (in worktree) |
| Push | `git push origin <branch>` (in worktree) |
| Merge (no-ff) | `git merge <source> --no-ff -m "<message>"` |
| Delete branch | `git branch -D <branch>` |
| List worktrees | `git worktree list` |

---

## Appendix B: Dependencies

| Package | Purpose |
|---------|---------|
| `simple-git` | Node.js git CLI wrapper |
| `@octokit/rest` | GitHub REST API client |
| `@octokit/auth-app` | GitHub App JWT authentication |
| `jsonwebtoken` | JWT signing for GitHub App auth |
| `fs/promises` | Node.js file I/O (built-in) |

---

**Related Documents**:
- [mvp_high_level_requirements.md](./mvp_high_level_requirements.md) — Overall MVP requirements
- [mvp_architecture.md](./mvp_architecture.md) — System architecture
- [mvp_storage.md](./mvp_storage.md) — Storage model
