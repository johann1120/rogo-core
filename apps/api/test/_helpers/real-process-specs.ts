// The api specs whose subject is a real process — git on a temp repository, a spawned harness, the
// verification runner, a repo script — kept out of `pnpm check` (`default` / `isolated`) in the
// `real` vitest project: `pnpm --filter @rogo/api test:real`, and the post-deploy `tests` suite
// after every develop deploy (`scripts/post-deploy-tests.sh`). _plans/fake-only-build-gate.md.
//
// Everything else in the gate runs on fakes, and `test/_helpers/no-child-process.ts` (a setup
// file of `default` / `isolated`) fails a gate spec that starts a process. A file whose cases are
// mostly logic over a port keeps those in the gate and its real-process cases in a sibling
// `<name>.process.spec.ts`, listed here. Each entry says why the real thing is the subject.
// Paths are relative to apps/api; `test/unit/real-process-specs.spec.ts` guards the list.
export const REAL_PROCESS_SPEC_REASONS: Readonly<Record<string, string>> = {
  'test/integration/question-history.process.spec.ts':
    'the logs shell command with Python formatting and fixed Loki pages',
  'test/integration/activity-replay-subscriptions.process.spec.ts':
    'separate Node permission boundaries over replay session homes',
  'test/integration/activity-replay-checks.process.spec.ts':
    'Offline verification against a disposable container',
  'test/integration/activity-replay-developer.process.spec.ts':
    'Runs a developer replay against disposable services.',
  'test/integration/activity-replay-executor.process.spec.ts':
    'Two isolated executor processes with temporary Git, PostgreSQL, Redis and Temporal',
  'test/integration/activity-replay-database.process.spec.ts':
    'migration, exact pre-attempt restoration and cleanup of an isolated temporary PostgreSQL container',
  'test/integration/activity-replay-workspace.process.spec.ts':
    'selected Git packs, indexes and future-object isolation in two real temporary repositories',
  'test/integration/activity-replay-snapshot.process.spec.ts':
    'Core source snapshots and fresh builds from a real temporary Git checkout',
  'test/integration/git-files-at-revision.process.spec.ts':
    'the shared selected-file batch read contract against a real temporary repository',
  'test/integration/git-blob-batch.process.spec.ts':
    'complete cat-file batch and git-show compatibility semantics on real temporary repositories',
  'test/integration/git-churn-batch.process.spec.ts':
    'batched path history parity with independent git rev-list counts on real merge histories',
  'test/integration/git-execution.process.spec.ts':
    'shared Git transport parity, real cancellation/group cleanup and physical repository identity',
  'test/integration/ask-hotfix.process.spec.ts':
    'an independent Ask hotfix worktree, commit, push and host PR boundary on real temporary git',
  'test/integration/ask-sandbox.process.spec.ts':
    'the confined Ask Docker boundary and process termination on lease loss',
  // ── git, through SimpleGitService or simple-git, on temp repositories ──────────────────────
  'test/integration/check-fingerprint.int.spec.ts':
    'the fingerprint of a real checkout, taken by git and npm',
  'test/integration/dev-worktree.int.spec.ts': 'a developer worktree cut from a real bare clone',
  'test/integration/experiment-workspace.process.spec.ts':
    'an experiment workspace on a real repository: its checkout, install and one test run',
  'test/integration/functional-area-store.int.spec.ts':
    'the area list read from real clones at a ref',
  'test/integration/git-base-moves.int.spec.ts': 'the BaseMoves contract against its git adapter',
  'test/integration/intake-checkouts.int.spec.ts':
    'the IntakeCheckouts contract against its git adapter',
  'test/integration/look-only-copy.int.spec.ts': 'a look-only checkout made and removed by git',
  'test/integration/prepare-redo.int.spec.ts': 'a redo resetting a real worktree to its base',
  'test/integration/repository-question-checkouts.process.spec.ts':
    'pinned question roots, checked copies, ownership and cleanup over a real bare repository',
  'test/integration/read-only-worktrees.int.spec.ts':
    'read-only worktrees of a real bare clone and their locks',
  'test/integration/simple-git-service.int.spec.ts': 'SimpleGitService itself',
  'test/integration/squash-merge.process.spec.ts':
    'a change request squashed into one commit on a real target, pushed, and its branch deleted',
  'test/integration/worktree-ownership.int.spec.ts': 'worktree ownership on real git worktrees',
  'test/integration/worktree-snapshot.int.spec.ts': 'a worktree snapshot taken by git',
  'test/unit/change-requests/browser-report.process.spec.ts':
    'the browser report built from a real worktree diff',
  'test/unit/change-requests/cr-scope-developer-revise.process.spec.ts':
    'what changed since a revise base, counted by git',
  'test/unit/change-requests/doer-reviewer-circumstances.process.spec.ts':
    'C22: the tree under review taken by git on the worktree',
  'test/unit/change-requests/repo-env-key-reader.process.spec.ts':
    'the default I/O reading a cached origin ref from a real clone',
  'test/unit/change-requests/review-bench-claims-verified.process.spec.ts':
    'the look-only copy the bench hands the verifier, by git',
  'test/unit/change-requests/review-bench-worktrees.spec.ts':
    'the review bench’s worktree pool on a real repository',
  'test/unit/change-requests/review-staleness.process.spec.ts':
    'the delivered tree and the tree under review, taken by git',
  'test/unit/change-requests/revise-scope-rule.process.spec.ts':
    'the revise scope rule over a real work tree and its pinned trees',
  'test/unit/run-insights/git-run-checkouts.spec.ts': 'run checkouts made by git',
  'test/unit/shared/citation/claim-checks.process.spec.ts':
    'the review bench’s labelled claims read at their base SHAs in this clone',
  'test/unit/shared/git-failure.process.spec.ts': 'how SimpleGitService reports git’s own failures',
  'test/unit/shared/simple-git-diff-own-change.spec.ts':
    'SimpleGitService’s diff of its own change',
  'test/unit/shared/simple-git-ensure-bare-clone.process.spec.ts':
    'ensureBareClone’s retry of a real ref-lock race',
  'test/unit/shared/simple-git-worktree-reads-take-no-lock.spec.ts':
    'that git reads of a live worktree take no index.lock',
  // ── the verification runner and run_check, running real commands ───────────────────────────
  'test/unit/change-requests/base-command-run.process.spec.ts':
    'the git adapter’s base checkout on a real clone, and a real command run in it',
  'test/unit/change-requests/base-verification.process.spec.ts':
    'the base run’s real install, lint cache and build info, kept through a real reset',
  'test/unit/change-requests/document-script-check.spec.ts':
    'a document’s allowlisted script run end to end on the real runner',
  'test/unit/change-requests/managed-verification-runner.spec.ts':
    'the managed verification runner',
  'test/unit/change-requests/run-check.spec.ts': 'run_check on the real runner and its write guard',
  'test/unit/change-requests/run-check-write-protection.baseline.process.spec.ts':
    'the real write guard on a file too big to hold',
  'test/unit/change-requests/spec-manifest-verification.spec.ts':
    'the required script’s spec manifest run by the real runner',
  'test/unit/change-requests/verification-command-selection.baseline.process.spec.ts':
    'the commands the real runner starts: the default scripts, the override, the install',
  'test/unit/change-requests/verification-command-started.spec.ts':
    'the runner’s started line before a real command',
  'test/unit/change-requests/verification-environment.process.spec.ts':
    'checks run in a real worktree with its environment',
  'test/unit/change-requests/verification-process.spec.ts': 'the verification child process itself',
  'test/unit/change-requests/verification-runner-env.process.spec.ts':
    'the env a real check process sees, from the repo env file',
  // ── harness and session processes ──────────────────────────────────────────────────────────
  'test/unit/agent-execution/acp-fake-agent-process.spec.ts':
    'the ACP process fake as a real child over stdio',
  'test/unit/agent-execution/claude-code-command-rules.process.spec.ts':
    'the real Claude Code CLI’s own permission check holding deny rules under bypassPermissions',
  'test/unit/agent-execution/session-leash.spec.ts': 'the session leash on real child processes',
  'test/unit/agent-execution/session-lease-holder.spec.ts':
    'a lost lease reaching real leashed children',
  'test/unit/agent-execution/session-takeover.process.spec.ts':
    'a session takeover across processes',
  'test/unit/platform/editor-bridge.process.spec.ts': 'a spawned `rogo-mcp serve` and its stdout',
  // ── repo scripts run as they are ───────────────────────────────────────────────────────────
  'test/unit/change-requests/preview-deployer-env.process.spec.ts':
    'the env ChildProcessPreviewDeployer’s command sees',
  'test/unit/change-requests/preview-ownership-labels.spec.ts':
    '`deploy-local.sh` / `stop-local.sh` run against a stub docker',
  'test/unit/platform/e2e-stack-scope.spec.ts': '`scripts/e2e-stack.sh` run in a temp checkout',
  'test/unit/platform/logs-audit-format.spec.ts': '`scripts/logs-audit-format.py` fed fixed pages',
  'test/unit/platform/setup-repo-env.spec.ts': 'the setup-repo scripts on temp repositories',
  'test/unit/shared/byte-identity-issue-text-env.process.spec.ts':
    'env.ts formats its issues at module load and exits: its row loads it in a child process',
};

export const REAL_PROCESS_SPECS: readonly string[] = Object.keys(REAL_PROCESS_SPEC_REASONS);
