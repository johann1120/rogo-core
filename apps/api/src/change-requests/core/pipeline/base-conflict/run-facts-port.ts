// What a merge resolution's run tools are handed (model-step-tools 9.1), as types alone: a leaf, so
// the run facts (`run-tools/run-facts.ts`) name them without importing what builds them
// (`run-facts.ts`, `resolution.ts`, `conflict-reads.ts`), which reach the engine.

import type { MergeResolutionChoice } from '@rogo/api-schemas';

import type { ResolvedPath } from '../../../../shared/core/ports/GitService.port.js';
import type { CheckAnswer } from '../../verification/check-runs.js';

// One conflict's proposed answer, as the submit carries it (its `why` is not needed here).
export interface ProposedResolution {
  readonly conflictId: string;
  readonly choice: MergeResolutionChoice;
  readonly text?: string | null;
}

// One file as the proposal leaves it.
export interface ComposedFile {
  readonly path: string;
  // Its text; null: the merge removes it.
  readonly content: string | null;
  // Taken whole from one side (a whole-file conflict): `left` the target, `right` the change.
  readonly takes?: 'left' | 'right';
}

export interface ComposedResolution {
  readonly leftSha: string;
  readonly rightSha: string;
  // How the merge writer would settle each conflicted path.
  readonly paths: readonly ResolvedPath[];
  readonly files: readonly ComposedFile[];
}

// What a read of the merge conflict answers: its data, or why there is none.
export type ConflictRead = { error: string } | Record<string, unknown>;

/** The merge conflict as the run's `conflict`, `preview_resolution` and `check_resolution` see it. */
export interface MergeResolutionRunFacts {
  // Every conflict by id, the two shas, the target's commits.
  readonly conflicts: () => Record<string, unknown>;
  readonly conflict: (id: string) => ConflictRead;
  readonly preview: (resolutions: readonly ProposedResolution[]) => Promise<ComposedResolution>;
  readonly check: (
    resolutions: readonly ProposedResolution[],
    waitMs: number,
  ) => Promise<CheckAnswer>;
}
