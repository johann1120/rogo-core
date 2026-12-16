import { z } from 'zod';

import { listQuerySchema } from '../shared/common.js';
import { usageSummarySchema } from '../shared/usage-summary.js';
import { parkedGateRefSchema } from './agent-interface/ticket-tools.js';
import { assessmentAreaSchema, requestKindSchema } from './intake/assessment.js';

// The ONE change-request status vocabulary (architecture-review Phase 8).
// The api domain, the workflow's status projection, the web reducer and
// every terminal/active check import these — nothing restates the list.
export const crStatusSchema = z.enum([
  'draft',
  'requirements',
  'design',
  'design_review',
  'planning',
  'plan_review',
  'implementation',
  'final_review',
  'completed',
  'blocked',
  // A person stepped into a running step and has not carried on yet (04-join-any-session). Active,
  // not terminal; apart from `blocked` so a person can see what waits on them, and so nothing that
  // acts on a park (triage, the auto-resume, the Dispatcher) ever acts on it.
  'stepped_in',
  'paused',
  'failed',
  'cancelled',
]);
export type CrStatus = z.infer<typeof crStatusSchema>;
export const CR_STATUSES: readonly CrStatus[] = crStatusSchema.options;
// A closed workflow: no control, no ticket, no further transition.
export const CR_TERMINAL_STATUSES: ReadonlySet<CrStatus> = new Set<CrStatus>([
  'completed',
  'failed',
  'cancelled',
]);
// Started and not closed (`draft` is neither: nothing runs yet).
export const CR_ACTIVE_STATUSES: ReadonlySet<CrStatus> = new Set<CrStatus>(
  CR_STATUSES.filter((s) => s !== 'draft' && !CR_TERMINAL_STATUSES.has(s)),
);
export function isTerminalCrStatus(status: string): boolean {
  return CR_TERMINAL_STATUSES.has(status as CrStatus);
}

// ── Phase 10 — workflow health, as the snapshot carries it ──────────────────
// Whether the workflow can still act. `stuck` means Temporal cannot replay the
// run's history against the current code: signals are accepted and never
// executed. Null on the snapshot for a draft or a terminal CR.
export interface WorkflowHealthFacts {
  stuck: boolean;
  attempt: number;
  reason: string | null;
}

// One sentence, written once, so the api's refusal, its status note and the
// web banner say the same thing. It has to explain itself: "stuck" alone sends
// a reader hunting for a bug in the step they were looking at, which is never
// where this lives.
export function workflowStuckSentence(health: WorkflowHealthFacts): string {
  const detail = health.reason === null ? '' : ` — ${health.reason}`;
  return (
    `workflow-stuck: it cannot replay its own history ` +
    `(failed workflow task, attempt ${String(health.attempt)})${detail}. ` +
    'This happens when the workflow code changed while this change request was mid-run. ' +
    'Signals are accepted and never executed, so nothing sent here would run.'
  );
}

export const crProjectionIdentitySchema = z.object({
  generation: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});

export const changeRequestSchema = z.object({
  // Read endpoints always identify their durable state; mutation responses may omit it.
  projection: crProjectionIdentitySchema.optional(),
  id: z.uuid(),
  repositoryId: z.uuid(),
  crNumber: z.number().int().positive(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  status: crStatusSchema,
  // bug | feature | change | chore. Null = unclassified: filed before intake
  // ran, or the requester left it to the analyst and the assessment is not in.
  kind: requestKindSchema.nullable(),
  targetBranch: z.string(),
  // Whether cr_closer lands the branch on targetBranch (true) or stops at the
  // pushed branch + open PR (false — a cr:test / cr:drive run).
  autoMerge: z.boolean(),
  featureBranchName: z.string().nullable(),
  worktreePath: z.string().nullable(),
  createdBy: z.string().nullable(),
  // JSONB extension point; `areas` holds the request-intake code-map
  // classification once the assessment persists.
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // Bumped on every write the CR page shows; the page compares it before it
  // refetches, and rejects a snapshot stamped below the one it holds.
  revision: z.number().int().nonnegative(),
});
export type ChangeRequest = z.infer<typeof changeRequestSchema>;

export const createChangeRequestBodySchema = z.object({
  repositoryId: z.uuid(),
  title: z.string().min(1).max(500),
  // `requirements` is the seed body written to requirements.md.
  requirements: z.string().min(1).max(100_000),
  description: z.string().max(10_000).nullish(),
  // What the requester says this is. Omitted means unstated — the analyst
  // classifies during intake. Never defaulted: a guess is not a statement.
  kind: requestKindSchema.optional(),
  targetBranch: z.string().min(1).max(255).optional(),
  // Whether cr_closer may merge into targetBranch. Omitted = true (the column
  // default). Test harnesses pass false so a run never moves the branch it
  // targets. Create-only: a run's contract does not change mid-run.
  autoMerge: z.boolean().optional(),
  // Code-map area ids the owner tagged on the intake surface.
  // Stored as metadata.requestedAreas; a prior for the analyst, not a gate.
  areas: z.array(z.string().min(1).max(64)).max(16).optional(),
});
export type CreateChangeRequestBody = z.infer<typeof createChangeRequestBodySchema>;

// `POST /dev/change-requests` (outside production; stage 2 chunk 4c): a CR
// made the way change request intake makes one, for the test harnesses and
// dev. `intakeResult` defaults to the Null intake's minimal assessment;
// `assignments` pins agents at the CR's scope before anything starts; `start`
// starts it in the same call.
export const devCreateChangeRequestBodySchema = createChangeRequestBodySchema.extend({
  intakeResult: z.record(z.string(), z.unknown()).optional(),
  assignments: z
    .array(z.object({ activityType: z.string().min(1).max(100), agentId: z.uuid() }))
    .max(64)
    .optional(),
  start: z.boolean().optional(),
});
export type DevCreateChangeRequestBody = z.infer<typeof devCreateChangeRequestBodySchema>;

// One-surface UX (request-intake ux-one-surface.md): the request text stays
// editable while the CR is a draft or its request intake is running. Title
// updates never re-slug — branch/worktree/doc paths are minted at create.
export const updateChangeRequestBodySchema = z
  .object({
    title: z.string().min(1).max(500).optional(),
    requirements: z.string().min(1).max(100_000).optional(),
    // The operator's assurance-level pin for THIS change request
    // (review-levels): 1–3 pins the level every gate runs at, null clears
    // the pin. Editable under the same rule as the text — the pin is part of
    // how the request is set up, not something to move mid-review.
    assuranceLevelPin: z.union([z.literal(1), z.literal(2), z.literal(3), z.null()]).optional(),
  })
  .refine(
    (b) =>
      b.title !== undefined || b.requirements !== undefined || b.assuranceLevelPin !== undefined,
    { message: 'at least one of title, requirements or assuranceLevelPin is required' },
  );
export type UpdateChangeRequestBody = z.infer<typeof updateChangeRequestBodySchema>;

// The operator's correction to the code-map classification.
//
// NOT the owner's create-time guess (`metadata.requestedAreas`) — this
// REPLACES what the analyst classified, and it binds: the handler writes it
// back through the intake activity's output, which is where read scope,
// document selection, the design-triage rigor floor and the commit scope
// verdict all read areas from. Same rules as the intake submit gate: at least
// one `primary`, and every id known to the repo's compiled area index.
export const updateCrAreasBodySchema = z.object({
  areas: z.array(assessmentAreaSchema).min(1).max(16),
});
export type UpdateCrAreasBody = z.infer<typeof updateCrAreasBodySchema>;

// Operator redo — the step to rewind to, named by the activity the operator
// clicked. The server resolves it to a step index against the definition the
// CR is running; a reviewer resolves to the gate cycle that hosts it.
// `phaseId` names a redo into that PHASE's own step (the plan-progress phase
// card's Redo action) — omitted, this is the original CR-level redo.
//
// Redo a finished step (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a):
// `activityType: 'implementation'` redoes the whole build; `instructions` reach
// the redone step's first cycle; `updateBase` merges main in after the reset;
// `previewToken` is the one `GET …/redo/preview` gave, and a redo whose preview
// moved since is refused PREVIEW_CHANGED. Without a token the preview is not
// compared: the control bar's Redo sends none until the redo dialog replaces it.
//
// `expectedRunId` is the workflow run the page showed (the preview's `runId`): the redo
// (_plans/one-redo-always-available.md) terminates that run and starts the next one at the step;
// another run in its place refuses STALE, unless it is the restart of that one.
export const redoBodySchema = z.object({
  activityType: z.string().min(1).max(100),
  phaseId: z.string().min(1).optional(),
  instructions: z.string().max(8000).optional(),
  updateBase: z.boolean().optional(),
  // Run on today's CR definition instead of the frozen one (from a CR step whose earlier steps
  // are unchanged).
  currentDefinition: z.boolean().optional(),
  previewToken: z.string().min(1).max(128).optional(),
  expectedRunId: z.string().min(1).max(200),
});
export type RedoBody = z.infer<typeof redoBodySchema>;

// `GET /api/change-requests`: a page of them, with `customerId` only that
// customer's (the CRs of its repositories), and with `productId` too only that
// product's — which names a product of that customer, so it needs it. A
// filter, not access control.
export const changeRequestListQuerySchema = listQuerySchema
  .extend({
    customerId: z.uuid().optional(),
    productId: z.uuid().optional(),
  })
  .refine((query) => query.productId === undefined || query.customerId !== undefined, {
    message: 'productId needs customerId',
    path: ['productId'],
  });
export type ChangeRequestListQuery = z.infer<typeof changeRequestListQuerySchema>;

export const redoPreviewQuerySchema = z.object({
  activityType: z.string().min(1).max(100),
  phaseId: z.string().min(1).optional(),
});
export type RedoPreviewQuery = z.infer<typeof redoPreviewQuerySchema>;

const redoCommitSchema = z.object({ sha: z.string(), subject: z.string() });

// What a redo replaces (9a "What a redo replaces: the preview"). Times are ISO.
export const redoPreviewSchema = z.object({
  target: z.object({
    scope: z.enum(['cr', 'implementation', 'phase']),
    stepIndex: z.number().int(),
    phaseId: z.string().nullable(),
    label: z.string(),
  }),
  // Each step from the target to the end; the implementation lists its phases.
  runsAgain: z.array(z.object({ label: z.string(), phases: z.array(z.string()) })),
  // Produced documents a replaced step wrote; their earlier versions stay in git.
  documents: z.array(z.object({ path: z.string(), step: z.string(), writtenAt: z.string() })),
  verdicts: z.array(z.object({ step: z.string(), activityType: z.string(), verdict: z.string() })),
  tickets: z.array(
    z.object({ id: z.string(), step: z.string(), activityType: z.string(), kind: z.string() }),
  ),
  // The phases superseded, when the target is at or before the build.
  phases: z.array(
    z.object({
      phaseNumber: z.number().int(),
      name: z.string(),
      status: z.string(),
      commitSha: z.string().nullable(),
      files: z.array(z.string()),
    }),
  ),
  branch: z.object({
    head: z.string().nullable(),
    // A redo from the first step, a restart (_plans/conversation-windows-and-detail-level.md
    // Phase 6): the branch starts over at `origin/<base>`'s head, its intake carried onto it, and
    // there is nothing to update from main. False on a request filed before it was said.
    startsOver: z.boolean().default(false),
    // The commit it returns to — for a start over, the target branch's head; null: it is not
    // reset, and `notReset` says why (`no_base`: origin has no target branch to start over on).
    resetTo: z.string().nullable(),
    notReset: z.enum(['no_head_at_start', 'no_worktree', 'no_base']).nullable(),
    dropped: z.object({ count: z.number().int(), commits: z.array(redoCommitSchema) }),
    base: z.object({
      branch: z.string(),
      sha: z.string().nullable(),
      // Commits `origin/<base>` has that the reset point does not.
      ahead: z.number().int(),
      // Whether they merge cleanly (`git merge-tree`); null when the base is unknown.
      clean: z.boolean().nullable(),
      conflicts: z.array(z.string()),
      // Whether the branch as it is now merges cleanly, when the redo resets it to an earlier point
      // (_plans/next-actions.md 4.7): a merge the redo drops may have settled the conflicts it
      // will meet again. Absent when not checked (nothing dropped, the reset point clean, or the
      // base unknown).
      headClean: z.boolean().nullable().optional(),
    }),
  }),
  // The finished sessions' cost of the replaced steps; null when one is not priced.
  spentUsd: z.number().nullable(),
  // The tokens and split behind `spentUsd`, over the same finished sessions
  // (tokens-and-cost-everywhere 5.2). Absent on a request filed before it: read as "tokens not
  // recorded".
  usage: usageSummarySchema.optional(),
  previewToken: z.string(),
});
export type RedoPreview = z.infer<typeof redoPreviewSchema>;

// `GET …/redo/preview` and the `redo_preview` tool: the preview, with the workflow run the redo
// would terminate and replace — what the page sends back as the redo's `expectedRunId`. Kept apart
// from `redoPreviewSchema`, the shape a redo request stores as what it `replaces`.
export const redoPreviewViewSchema = redoPreviewSchema.extend({ runId: z.string() });
export type RedoPreviewView = z.infer<typeof redoPreviewViewSchema>;

// Why a redo from a step would be refused (`redoFrom`'s refusal code and its sentence).
export const redoStepRefusalSchema = z.object({ code: z.string(), says: z.string() });
export type RedoStepRefusal = z.infer<typeof redoStepRefusalSchema>;

// `GET /api/change-requests/:id/redo/steps` (_plans/one-redo-always-available.md, Phase 4): every
// step of the change request's frozen pipeline — its CR steps, each phase's steps after the
// phases step — with the activity its redo is sent with (`activityType`, `phaseId`, as the preview
// and the redo take them), its state key (`cr/<stepId>`, `phase:<phaseId>/<stepId>`) and whether
// a redo from it would be refused now. `runId` is the run a redo would replace (the page's
// `expectedRunId`); null when there is none, and then every step is refused with that reason.
// `restart` is the page's Restart (`POST …/restart`): refused or not, also when no step is listed —
// a change request stranded on an older workflow version (no state record) lists none and is
// restarted all the same; a draft is refused NOT_STARTED, one with no definition NO_DEFINITION.
export const redoStepsViewSchema = z.object({
  runId: z.string().nullable(),
  restart: z.object({ refusal: redoStepRefusalSchema.nullable() }),
  steps: z.array(
    z.object({
      stepKey: z.string(),
      activityType: z.string(),
      phaseId: z.string().nullable(),
      stepIndex: z.number().int(),
      label: z.string(),
      refusal: redoStepRefusalSchema.nullable(),
    }),
  ),
});
export type RedoStepsView = z.infer<typeof redoStepsViewSchema>;

// `GET /api/change-requests/:id/redo/requests`: the change request's redo requests, newest
// first, as its page's activity history lists them (9a "Screens"): who asked, when, which step,
// the instructions, what the person confirmed it replaces, and what `prepareRedo` did — the
// reset, the update from main and, when that conflicted, its files.
export const redoOutcomeSchema = z.enum(['applied', 'update_conflicted', 'failed', 'superseded']);

export const redoRequestViewSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  label: z.string(),
  phaseId: z.string().nullable(),
  instructions: z.string().nullable(),
  updateBase: z.boolean(),
  // A person by their subject; a system by its name; a person through a model as
  // "<person> via chat" (11-rogo-toolsets, `person_via_model`).
  requestedBy: z.object({
    kind: z.enum(['person', 'system', 'person_via_model']),
    name: z.string(),
  }),
  requestedAt: z.string(),
  headBefore: z.string().nullable(),
  resetTo: z.string().nullable(),
  baseAfter: z.string().nullable(),
  // The files the update from main conflicted in.
  conflict: z.array(z.string()).nullable(),
  phasesSupersededAt: z.string().nullable(),
  appliedAt: z.string().nullable(),
  // Null while it waits for the workflow to prepare it.
  outcome: redoOutcomeSchema.nullable(),
  reason: z.string().nullable(),
  // The preview the person confirmed; null when what was kept does not read as one.
  replaces: redoPreviewSchema.nullable(),
});
export type RedoRequestView = z.infer<typeof redoRequestViewSchema>;

// Operator override of the review gate the CR is parked on
// (_plans/review-override.md). The gate is the one the running workflow reports,
// so a normal review needs only why. A phase closer also requires the exact
// expected attempt: a resumed or redone closer cannot inherit an old acceptance.
export const overrideReviewBodySchema = z.object({
  reason: z.string().trim().min(1).max(2000),
  expected: parkedGateRefSchema.optional(),
});
export type OverrideReviewBody = z.infer<typeof overrideReviewBodySchema>;

// A grant answers one exact exhausted park. A stale page cannot grant a later gate.
export const grantGateBudgetBodySchema = z.strictObject({
  budget: z.enum(['review', 'checks']),
  rounds: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(1),
  expected: z.strictObject({
    generation: z.number().int().nonnegative(),
    parkId: z.string().min(1),
    stepKey: z.string().min(1),
    cycle: z.number().int().nonnegative(),
  }),
});
export type GrantGateBudgetBody = z.infer<typeof grantGateBudgetBodySchema>;

export const startChangeRequestResponseSchema = z.object({
  workflowId: z.string(),
  correlationId: z.uuid(),
});
export type StartChangeRequestResponse = z.infer<typeof startChangeRequestResponseSchema>;

// ── Phase 6 — events replay query (used by the reconnect path) ──────────────
export const crEventsQuerySchema = z.object({
  since: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type CrEventsQuery = z.infer<typeof crEventsQuerySchema>;

// ── Phase 6 — wire shape of a single archived event row ────────────────────
export const workflowEventOnWireSchema = z.object({
  // The event's stable id (its event_log row's). The agent interface's `cr_events` carries it, so
  // one event can be read again whole; the replay route and the live fanout leave it out
  // (_plans/failure-logging-and-diagnosis.md, 6.5).
  id: z.string().optional(),
  type: z.string(),
  correlationId: z.string(),
  changeRequestId: z.string(),
  phaseId: z.string().nullable(),
  occurredAt: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type WorkflowEventOnWire = z.infer<typeof workflowEventOnWireSchema>;
