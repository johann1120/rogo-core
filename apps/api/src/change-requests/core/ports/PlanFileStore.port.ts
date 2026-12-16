// The `plan.yaml` read/update port (`plan-phases-and-steps.md` Design §2).
// Three operations: parse-and-validate on read, a whole-file write, and
// read → mutate → serialize → write as one call. The plan is the CR store's
// (one-cr-store 9.2, 9.3): read from the store, written to the store and then
// out to the worktree, whose file is its export. Never runs git itself — the
// phase committer's whole-tree `git add -A` sweeps the file in with every
// other change, so a second writer that also ran git would race it.

import type { PlanFile } from '@rogo/api-schemas';

export interface IPlanFileStore {
  // Parse + validate the change request's `<crDocsDir>/plan.yaml` as the store
  // holds it (`crDocsDir` absolute, or relative to `worktreePath`). null when
  // the plan is absent, unreadable, or fails `planFileSchema` — callers (the
  // snapshot) decide what "no plan yet" vs "malformed plan" means; this never
  // throws.
  read(worktreePath: string, crDocsDir: string, changeRequestId: string): Promise<PlanFile | null>;

  // Whole-file write from a fresh object — the reset path. The renderer's own
  // first write goes through `IArtifactPersister.writeArtifact`, not this.
  write(
    worktreePath: string,
    crDocsDir: string,
    plan: PlanFile,
    changeRequestId: string,
  ): Promise<void>;

  // read → mutate the object → serialize → write, as one call. Throws if the
  // file is missing or fails to parse — every caller runs after the planner
  // has rendered the file, so a missing file here is a real bug, not a race.
  update(
    worktreePath: string,
    crDocsDir: string,
    mutate: (plan: PlanFile) => PlanFile,
    changeRequestId: string,
  ): Promise<PlanFile>;
}

let _impl: IPlanFileStore | undefined;

export function registerPlanFileStore(impl: IPlanFileStore): void {
  _impl = impl;
}

export function getPlanFileStore(): IPlanFileStore {
  if (!_impl) {
    throw new Error('IPlanFileStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPlanFileStore(): void {
  _impl = undefined;
}
