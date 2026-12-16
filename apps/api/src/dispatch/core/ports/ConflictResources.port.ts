// What a change request's code changes touch that two pieces of work must never both change at
// once — database tables and models, migrations, the workflow version — read from its committed
// changes and its planned database targets (`resources/`). Read in process when the Dispatcher's
// facts are built, so the in-sync conflict score (`decide.ts`) can say 5. One read per head.

import type { DispatchChangeRequest } from '../facts/facts.js';
import type { ResourceExtraction } from '../overlap-score/resources/index.js';

export interface ConflictEvidence {
  resources: ResourceExtraction;
  // Per changed path, the base-side line ranges its hunks replace (`gitDiffHunkRanges`).
  changedLines: Readonly<Record<string, readonly (readonly [number, number])[]>>;
}

export interface IConflictResources {
  // Null when it has no identity to read (no base). A failed read rejects.
  of(cr: DispatchChangeRequest): Promise<ConflictEvidence | null>;
}
