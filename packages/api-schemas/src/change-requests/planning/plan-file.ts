// `plan.yaml` — the one shape every reader parses (`_rogo/change-requests/CR-
// <n>-<slug>/plan.yaml`, `plan-phases-and-steps.md` Design §1). Rendered by
// the release-plan renderer from a validated `submit_release_plan` payload,
// then updated in place by `IPlanFileStore` as phases and steps move through
// their lifecycle. Whole-file: every write serializes the full object, never
// a text edit — parse → validate → mutate → serialize is the only path in.
//
// This is deliberately NOT `submitReleasePlanSchema` reused as-is: the file
// carries runtime state (`status`, `note`, `startedAt`, `doneAt`) the planner
// never declares, and drops the submission's own planning-time facts (a
// file's `existing`/`new` status, `after`/`why` phase ordering, `delivers`,
// `deviations`) that have no role once the plan is a file being followed.

import { z } from 'zod';

export const planStepStatusSchema = z.enum(['pending', 'in_progress', 'done', 'blocked']);
export type PlanStepStatus = z.infer<typeof planStepStatusSchema>;

export const planPhaseStatusSchema = z.enum([
  'pending',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
]);
export type PlanPhaseStatus = z.infer<typeof planPhaseStatusSchema>;

export const planStatusSchema = z.enum(['planned', 'in_progress', 'completed']);
export type PlanStatus = z.infer<typeof planStatusSchema>;

// A step's `note` in the file. `report_step` takes a longer one and cuts it
// to this at a sentence, marked (pipeline-efficiency #1c) — the note is shown,
// never read as data, so an overrun is not worth a refused call.
export const PLAN_FILE_STEP_NOTE_MAX = 300;

// The most `does` entries a stored plan step holds, the summary included — the
// fixed ceiling every reader of a stored plan reads at (settings-registry
// decision 5 / 1.4a): `plan.yaml` here and `storedReleasePlanSchema`. Never the
// submit cap (`RELEASE_PLAN_SUBMIT_CAPS`), which only drives what a planner may
// submit; it stays at least as high as that setting's declared maximum, so a
// plan accepted under any allowed cap renders and reads back (CR-3: the file
// held 3 while the submit took 4, and the render threw).
export const PLAN_STEP_DOES_CEILING = 8;

// The spec files a step writes that only verification can run (developer-loop-speed-and-judge-
// convergence 5.3): an api e2e or web spec the developer's sandbox has no Docker for. Structured,
// never prose: the required verification script reads `specs` into the run's manifest
// (`ROGO_E2E_SPECS_FILE`, 5.5). It never relaxes the step's `doneMeans`, which still names only
// what the sandbox can do. Optional on every reader: a plan written before it parses.
export const PLAN_STEP_VERIFIED_BY_SPECS_MAX = 20;
export const planStepVerifiedBySchema = z.object({
  specs: z
    .array(z.string().min(1).max(300))
    .max(PLAN_STEP_VERIFIED_BY_SPECS_MAX)
    .describe(
      'Repo-relative paths of the spec files this step writes that only local verification can ' +
        "run (an e2e or browser spec the developer's sandbox cannot start). Never a command.",
    ),
});
export type PlanStepVerifiedBy = z.infer<typeof planStepVerifiedBySchema>;

// The step as it lives in the file: the planner's declaration plus the
// developer's `report_step` state. `startedAt`/`doneAt` are ISO instants.
export const planFileStepSchema = z.object({
  id: z.string().min(1).max(20),
  title: z.string().min(1).max(120),
  does: z.array(z.string().min(1).max(600)).min(1).max(PLAN_STEP_DOES_CEILING),
  files: z.array(z.string().min(1).max(300)).default([]),
  doneMeans: z.array(z.string().min(1).max(600)).min(1),
  after: z.array(z.string().min(1).max(20)).default([]),
  // The specs only verification runs (5.3). Absent: none — and every plan written before it.
  verifiedBy: planStepVerifiedBySchema.optional(),
  // The requirement ids this step's specs show (design-levels-adoption 9.3), where no detailed
  // design ran: the central requirement-spec check's source. Absent: none — every plan written
  // before it, and every plan after a detailed design.
  verifies: z.array(z.string().min(1).max(20)).optional(),
  status: planStepStatusSchema,
  note: z.string().max(PLAN_FILE_STEP_NOTE_MAX).optional(),
  startedAt: z.string().min(1).optional(),
  doneAt: z.string().min(1).optional(),
});
export type PlanFileStep = z.infer<typeof planFileStepSchema>;

// A phase in the file. `files` are paths only — the submission's
// `existing`/`new` claim is a planning-time fact, not carried here.
export const planFilePhaseSchema = z.object({
  id: z.string().min(1).max(20),
  title: z.string().min(1).max(120),
  status: planPhaseStatusSchema,
  satisfies: z.array(z.string().min(1)),
  files: z.array(z.string().min(1).max(300)),
  beyondCode: z.array(z.string().max(200)),
  steps: z.array(planFileStepSchema).min(1),
  // The functional areas the coder writes into the code map in this phase
  // (15-functional-domain-gates). Optional: a `plan.yaml` from before 15 parses.
  createsFunctionalAreas: z.array(z.string().min(1).max(64)).optional(),
});
export type PlanFilePhase = z.infer<typeof planFilePhaseSchema>;

export const PLAN_FILE_VERSION = 1;

// The plan's one-string summary. A release plan's summary is a LIST, joined
// with spaces into this field; a list whose joined text would not fit is cut at
// the last entry or sentence that does, marked (`submissionToPlanFile`) — never
// refused, and never a parse that fails the step after the submit was accepted.
export const PLAN_FILE_SUMMARY_MAX = 500;

export const planFileSchema = z.object({
  version: z.literal(PLAN_FILE_VERSION),
  cr: z.string().min(1),
  summary: z.string().min(1).max(PLAN_FILE_SUMMARY_MAX),
  status: planStatusSchema,
  phases: z.array(planFilePhaseSchema).min(1),
});
export type PlanFile = z.infer<typeof planFileSchema>;
