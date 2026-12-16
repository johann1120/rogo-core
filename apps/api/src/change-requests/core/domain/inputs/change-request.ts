import type { CrFunctionalAreaEntry } from '@rogo/api-schemas';

// Creating a change request and its implementation phases — `cr-page`.

export interface CreateChangeRequestInput {
  repositoryId: string;
  title: string;
  // Body written verbatim to `_rogo/change-requests/CR-{number}-{slug}/requirements.md`.
  requirements: string;
  description?: string | null;
  // What the requester says this is. Omitted stays null — the intake analyst
  // classifies. No default: an unstated kind is not a 'change'.
  kind?: string;
  // Defaults to the repository's `defaultBranch` when omitted.
  targetBranch?: string;
  // Whether cr_closer may merge into the target branch. Omitted = the column
  // default (true). A drill (cr:test, cr:drive) passes false.
  autoMerge?: boolean;
}

// A draft that arrives with its intake result (stage 2, chunk 4c), written in
// one transaction: the row, its `request_intake` record and the agents pinned
// at its scope. A second call with the same `originKey` returns the first CR.
export interface CreateDraftWithIntakeInput extends CreateChangeRequestInput {
  originKey: string;
  // Written with the row: what the intake classified (`kind`) and where the CR came from
  // (`origin`). `areas` is not here: it is the functional area list's projection.
  metadata: Record<string, unknown>;
  // The `request_intake` record's output, as a finished intake leaves it.
  intakeOutput: Record<string, unknown>;
  // Revision 1 of the CR functional area list (15-functional-domain-gates), `cr_intake`'s, written
  // in the same transaction with its projection on `metadata.areas`.
  functionalAreas: CrFunctionalAreaEntry[];
  assignments: { activityType: string; agentId: string }[];
  // The commit its brief was written against: the intake's pin for its
  // repository (_plans/initiatives-and-epics/detailed-design-stage4.md, 7b).
  // Omitted or null when the intake pinned none there.
  briefSha?: string | null;
}

// A draft rewritten from a rework's intake result (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9b): everything a creation wrote from its intake, but the origin, which stays the first
// intake's.
export interface RestateDraftInput {
  title: string;
  requirements: string;
  kind: string | null;
  // `kind`, `requestedAreas`: merged over the row's, `origin` kept.
  metadata: Record<string, unknown>;
  intakeOutput: Record<string, unknown>;
  // The restated intake's list: the next revision, `cr_intake`'s, in the same transaction.
  functionalAreas: CrFunctionalAreaEntry[];
  assignments: { activityType: string; agentId: string }[];
  briefSha: string | null;
}

export interface CreatePhaseInput {
  changeRequestId: string;
  phaseNumber: number;
  phaseName: string;
  description?: string;
  // The run the phase belongs to (`implementation_phases.run_id`, _plans/activity-data-model.md
  // 3.3): the change request's current run when the phase is made; null for a CR with no run (one
  // started before run history). Optional so a spec's hand-made phase stays valid; the one
  // production caller (`PhaseSynthesizer`) always says it.
  runId?: string | null;
}
