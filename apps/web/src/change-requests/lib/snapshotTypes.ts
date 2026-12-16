// Client-side mirrors of the API's CrSnapshot read model + live event shape.
// Kept here (not in @rogo/api-schemas) so the web app's tsc doesn't pull in
// the api-only zod chains for runtime types it never validates. The status
// vocabulary is the exception: ONE list, owned by @rogo/api-schemas
// (architecture-review Phase 8), re-exported so nothing here restates it.
//
// A BARREL, not a module. One file holding every stage's read-model shapes
// made this the crossroads that every change request had to edit
// (rogo-own-code-map §2: 291 lines, 72 importers). The shapes now sit in
// `snapshotTypes/` beside the area that owns them; this file re-exports them
// so no importer had to change.

export type {
  CrStatus,
  PlanFile,
  PlanFileStep,
  WorkflowHealthFacts as WorkflowHealth,
} from '@rogo/api-schemas';

export type * from './snapshotTypes/activities';
export type * from './snapshotTypes/change-request';
export type * from './snapshotTypes/checkpoints';
export type * from './snapshotTypes/phases';
export type * from './snapshotTypes/tickets';
export type * from './snapshotTypes/validation';
export type * from './snapshotTypes/workflow';
