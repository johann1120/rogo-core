// A look-only run on a harness that cannot hold one (`readOnly: 'checked'`,
// _plans/subscription-fallback/codex-look-only-steps.md) works in its own copy
// of the CR worktree: Rogo opens it before the run, reads what changed in it
// after, and throws it away. Nothing the run does there reaches the CR
// worktree, its index or its branch.

// One copy, as `IGitService.openLookOnlyCopy` made it.
export interface LookOnlyCopy {
  // Absolute: where the run works (its `cwd`).
  readonly path: string;
  // The CR worktree when the copy was made (`snapshotWorktree`): HEAD, the
  // working tree as a tree object (untracked files in, ignored ones out) and
  // the index as a tree.
  readonly start: { readonly head: string; readonly tree: string; readonly index: string };
  // The copy's refs when it was made, as one digest: a commit, a checkout, a
  // reset or a branch moved in the copy changes it.
  readonly refs: string;
}

// What the run changed in its copy. Empty: nothing.
export interface LookOnlyChanges {
  // The files whose content differs from `start.tree`: written, deleted or
  // created, repo-root-relative, sorted.
  readonly paths: readonly string[];
  // The copy's index differs from `start.index` (a stage or an unstage).
  readonly indexMoved: boolean;
  // HEAD or a ref moved in the copy (a commit, a checkout, a reset, a branch).
  readonly headMoved: boolean;
}

export function changedAnything(changes: LookOnlyChanges): boolean {
  return changes.paths.length > 0 || changes.indexMoved || changes.headMoved;
}

// The copy bound to one CR, handed by the executor into a look-only run whose
// agent has a `checked` link (`SubscriptionRunContext.lookOnlyCopy`). The gate
// opens one per link that runs, and removes it before anything else happens.
export interface LookOnlyCopyAccess {
  open(): Promise<LookOnlyCopy>;
  changes(copy: LookOnlyCopy): Promise<LookOnlyChanges>;
  remove(copy: LookOnlyCopy): Promise<void>;
  readonly kept?: boolean;
}

// The line added to a checked run's instructions: the step is look-only, and
// the run knows where it is and what happens to a write.
export const LOOK_ONLY_INSTRUCTION =
  'This step is look-only: change no file. You work in a copy of the worktree; anything you change there is thrown away and shown on the step.';
