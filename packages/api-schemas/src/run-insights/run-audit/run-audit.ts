// The Run Audit Service's route (_plans/cr-retro/run-audit-service.md, 5.1):
// `GET /api/change-requests/:id/run-audit` — a CR's latest audit, the audit its sealed record is
// still waiting for, or no record to audit.

import { z } from 'zod';

export const runAuditCrParamSchema = z.object({ id: z.uuid() });

export const runAuditSeveritySchema = z.enum(['blocking', 'advisory']);
export type RunAuditSeverity = z.infer<typeof runAuditSeveritySchema>;

export const runAuditCheckStatusSchema = z.enum(['pass', 'fail', 'not_applicable', 'error']);
export type RunAuditCheckStatus = z.infer<typeof runAuditCheckStatusSchema>;

export const runAuditCheckWireSchema = z.object({
  checkId: z.string(),
  title: z.string(),
  severity: runAuditSeveritySchema,
  status: runAuditCheckStatusSchema,
  error: z.string().nullable(),
});
export type RunAuditCheckWire = z.infer<typeof runAuditCheckWireSchema>;

export const runAuditFindingWireSchema = z.object({
  id: z.uuid(),
  checkId: z.string(),
  // Its check's: what a failure of it means for the audit.
  severity: runAuditSeveritySchema,
  // The step it is about (an activity type), what the CR page links it to.
  step: z.string().nullable(),
  key: z.string().nullable(),
  title: z.string(),
  suggestion: z.string().nullable(),
});
export type RunAuditFindingWire = z.infer<typeof runAuditFindingWireSchema>;

// What the run cost, from `run.numbers`: priced USD is a floor while a session on an API-key route
// went unpriced; a subscription session has no price by design.
export const runAuditCostWireSchema = z.object({
  costUsd: z.number(),
  unpricedSessions: z.number(),
  subscriptionSessions: z.number(),
  tokensIn: z.number(),
  tokensCached: z.number(),
  tokensOut: z.number(),
  attempts: z.number(),
  retries: z.number(),
  redos: z.number(),
  wallMs: z.number(),
});
export type RunAuditCostWire = z.infer<typeof runAuditCostWireSchema>;

// One obligation where it stood when the run sealed (design-review-convergence 7.9): on the final
// record of its producer's chain, its answer, its standing and its disputes over the chain.
export const runAuditObligationWireSchema = z.object({
  producer: z.string(),
  obligationId: z.string(),
  documentId: z.string(),
  level: z.string().nullable(),
  answer: z.string().nullable(),
  // `confirmed` | `disputed` | `unattested` | `not_reviewed` | `not_owed`.
  standing: z.string(),
  disputes: z.number().int(),
  resolved: z.boolean(),
  // The reviews whose dispute stands, and the last one's reason.
  disputedBy: z.array(z.string()),
  reason: z.string().nullable(),
});
export type RunAuditObligationWire = z.infer<typeof runAuditObligationWireSchema>;

// One coverage fact (7.10): a changed area or file no `must`/`explain` obligation reached, or a
// review finding no obligation covers.
export const runAuditCoverageWireSchema = z.object({
  kind: z.enum(['area', 'path', 'off_list', 'refused']),
  key: z.string(),
  step: z.string().nullable(),
  area: z.string().nullable(),
  concern: z.string().nullable(),
  weight: z.string().nullable(),
  detail: z.string().nullable(),
});
export type RunAuditCoverageWire = z.infer<typeof runAuditCoverageWireSchema>;

// How one reviewer record attested one producer's obligations (`attestation.quality@1`,
// in-session-doer-validation 10.3): a panel member is a reviewer of its own. A verdict given before
// its questions were answered, and replaced by the re-run that was given the answers, is counted
// all the same and marked `superseded`.
export const runAuditAttestationWireSchema = z.object({
  // Its activity type, a member's key after it (`design_review_l3~m2`).
  reviewer: z.string(),
  activityType: z.string(),
  // `reviewer` | `consolidator` | `panel_member`.
  role: z.string(),
  memberKey: z.string().nullable(),
  // The panel instance it ran in: its consolidator's record. Null outside a panel.
  panelRecordId: z.string().nullable(),
  // The gate step and the cycle.
  stepId: z.string().nullable(),
  cycle: z.number().int().nullable(),
  producer: z.string(),
  superseded: z.boolean(),
  // A person delivered it.
  person: z.boolean(),
  attested: z.number().int(),
  confirmed: z.number().int(),
  confirmedNoReason: z.number().int(),
  disputed: z.number().int(),
  // Confirmed over attested, 0..1; null when it attested nothing.
  confirmRate: z.number().nullable(),
});
export type RunAuditAttestationWire = z.infer<typeof runAuditAttestationWireSchema>;

// One obligation a panel member disputed and its consolidator confirmed, per panel instance
// (`attestation.quality@1`): the members that disputed it, the consolidator's reason and the first
// disputing member's.
export const runAuditPanelDivergenceWireSchema = z.object({
  // The consolidator's activity type.
  reviewer: z.string(),
  panelRecordId: z.string().nullable(),
  stepId: z.string().nullable(),
  cycle: z.number().int().nullable(),
  producer: z.string(),
  obligationId: z.string(),
  // The disputing members' keys, in panel order (`m1`, `m2`).
  disputedBy: z.array(z.string()),
  membersDisputing: z.number().int(),
  // The consolidator's reason for confirming, if it gave one.
  reason: z.string().nullable(),
  memberReason: z.string().nullable(),
  // A provisional verdict a re-run replaced.
  superseded: z.boolean(),
});
export type RunAuditPanelDivergenceWire = z.infer<typeof runAuditPanelDivergenceWireSchema>;

// One producer and document's claims on the records the run sealed with (`doer.claims@1`,
// in-session-doer-validation 10.4): how many it made and what backed them — code checked
// (`verified: checked`), the judge's call on the delivered answer, a review that attested it with
// its own evidence (a claim can have more than one), or none of these (claim-only) — and the
// judge's calls the doer was told of, with what became of them.
export const runAuditDoerClaimsWireSchema = z.object({
  producer: z.string(),
  documentId: z.string(),
  claims: z.number().int(),
  codeChecked: z.number().int(),
  judged: z.number().int(),
  reviewerAttested: z.number().int(),
  claimOnly: z.number().int(),
  // The claims whose answer the judge called against and the doer was told: fixed (the delivered
  // answer is judged `supports`), answered (kept, with a reply), not re-judged (the delivered
  // answer carries no call), unresolved (a call still stands against it, unanswered).
  judgeCalledOut: z.number().int(),
  judgeFixed: z.number().int(),
  judgeAnswered: z.number().int(),
  judgeNotRejudged: z.number().int(),
  judgeUnresolved: z.number().int(),
});
export type RunAuditDoerClaimsWire = z.infer<typeof runAuditDoerClaimsWireSchema>;

// The independent judge's run on one producer record (`doer.claims@1`): its rounds and calls,
// every result over every round by kind, and what became of the calls the doer was told of.
export const runAuditJudgeRunWireSchema = z.object({
  producer: z.string(),
  attemptId: z.string(),
  // The latest record of its producer chain: what the run sealed with.
  final: z.boolean(),
  rounds: z.number().int().nullable(),
  calls: z.number().int().nullable(),
  supports: z.number().int(),
  contradicts: z.number().int(),
  unsupported: z.number().int(),
  notChecked: z.number().int(),
  // Calls a follow-up bound kept from the doer.
  dropped: z.number().int(),
  calledOut: z.number().int(),
  fixed: z.number().int(),
  answered: z.number().int(),
  notRejudged: z.number().int(),
  unresolved: z.number().int(),
});
export type RunAuditJudgeRunWire = z.infer<typeof runAuditJudgeRunWireSchema>;

export const runAuditCatcherSchema = z.enum(['gate', 'ready_check', 'judge', 'none', 'unknown']);
export type RunAuditCatcher = z.infer<typeof runAuditCatcherSchema>;

// One item a run's in-session checks caught, or its ready-for-review turn answered
// (`review.ready_check@2`, 10.4): which check caught it — a gate refusal naming it, the ready
// turn's `changed`, a judge's call the doer was told of — the first of them, and whether a later
// reviewer disputed it anyway. A null flag: that check does not read the item (a thread), or — the
// gate — its catches are unknown (a refusal stored without its obligation ids).
export const runAuditReadyCheckWireSchema = z.object({
  activityType: z.string(),
  // `doer` | `reviewer`.
  role: z.string(),
  attemptId: z.string(),
  ref: z.string(),
  // `obligation` | `thread` | `other`.
  kind: z.string(),
  // The ready turn's `confirmed` | `changed`; null when it did not ask.
  outcome: z.string().nullable(),
  caughtByGate: z.boolean().nullable(),
  caughtByReadyCheck: z.boolean(),
  caughtByJudge: z.boolean().nullable(),
  judgeDropped: z.boolean().nullable(),
  caughtBy: runAuditCatcherSchema,
  disputedLater: z.boolean().nullable(),
  disputedBy: z.string().nullable(),
});
export type RunAuditReadyCheckWire = z.infer<typeof runAuditReadyCheckWireSchema>;

// `steps.stepped_in@1`'s rows (04-join-any-session, `audit@8`): one per step-in on the CR.
export const runAuditStepInWireSchema = z.object({
  stepInId: z.string(),
  activityRecordId: z.string(),
  activityType: z.string().nullable(),
  // `steer` | `copy`.
  mode: z.string(),
  by: z.string().nullable(),
  outcome: z.string().nullable(),
  requestedAt: z.string().nullable(),
  stopWaitMs: z.number().int().nullable(),
  chatMs: z.number().int().nullable(),
  carriedOn: z.boolean(),
  resumed: z.boolean().nullable(),
});
export type RunAuditStepInWire = z.infer<typeof runAuditStepInWireSchema>;

// Which run of the CR a final record is of (`cr_state.generation`, 0 for the first): a redone CR
// has a final record per run that ended, and its audit is the latest's
// (_plans/one-redo-always-available.md 1.8).
const recordGenerationSchema = z.number().int().nonnegative();

export const runAuditWireSchema = z.object({
  waivedChecks: z.number().int().nonnegative().optional(),
  id: z.uuid(),
  recordId: z.uuid(),
  // Null when the record was not found to say (an audit read without it).
  generation: recordGenerationSchema.nullable().default(null),
  changeRequestId: z.uuid(),
  crNumber: z.number().int(),
  checkSet: z.string(),
  crStatus: z.string().nullable(),
  sealedAt: z.iso.datetime().nullable(),
  auditedAt: z.iso.datetime(),
  rebuild: z.boolean(),
  // Every check of the set has an outcome; an incomplete audit counts as a blocking failure.
  complete: z.boolean(),
  blockingFailed: z.number().int(),
  advisoryFailed: z.number().int(),
  errored: z.number().int(),
  passed: z.number().int(),
  checks: z.array(runAuditCheckWireSchema),
  findings: z.array(runAuditFindingWireSchema),
  cost: runAuditCostWireSchema,
  // From `audit@4` on; empty for an audit under an older set.
  obligations: z.array(runAuditObligationWireSchema).default([]),
  coverage: z.array(runAuditCoverageWireSchema).default([]),
  // From `audit@6` on; empty for an audit under an older set.
  attestations: z.array(runAuditAttestationWireSchema).default([]),
  panelDivergences: z.array(runAuditPanelDivergenceWireSchema).default([]),
  doerClaims: z.array(runAuditDoerClaimsWireSchema).default([]),
  judgeRuns: z.array(runAuditJudgeRunWireSchema).default([]),
  readyChecks: z.array(runAuditReadyCheckWireSchema).default([]),
  // From `audit@8` on; empty for an audit under an older set.
  stepIns: z.array(runAuditStepInWireSchema).default([]),
});
export type RunAuditWire = z.infer<typeof runAuditWireSchema>;

export const runAuditResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('audited'), audit: runAuditWireSchema }),
  // The CR's latest final record is sealed; its audit is not written yet.
  z.object({
    state: z.literal('pending'),
    recordId: z.uuid(),
    sealedAt: z.iso.datetime(),
    generation: recordGenerationSchema.default(0),
  }),
  // No final record: the CR is still running, or ended before the recording cutoff.
  z.object({ state: z.literal('not_recorded') }),
]);
export type RunAuditResponse = z.infer<typeof runAuditResponseSchema>;
