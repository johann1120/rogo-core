import { z } from 'zod';
import { crStatusSchema } from './change-request.js';
import {
  CR_INTEGRATION_COMMENTS_MAX,
  CR_PARK_KINDS,
  CR_STATE_INPUT_KINDS,
  CR_STATE_REJECTED_LIMIT,
  CR_STATE_SCHEMA_VERSION,
} from './cr-state-values.js';
import { stopPointSourceSchema } from './stop-point.js';

export {
  CR_INTEGRATION_COMMENTS_MAX,
  CR_PARK_KINDS,
  CR_STATE_INPUT_KINDS,
  CR_STATE_MAX_BYTES,
  CR_STATE_REJECTED_LIMIT,
  CR_STATE_SCHEMA_VERSION,
} from './cr-state-values.js';

// Current progress is compact JSON. Payloads, prose and durable input dispositions belong to
// their owning stores; state retains identities, ordering and the small facts used by later steps.

const id = z.string().min(1).max(300);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const crGateValidatorRoleSchema = z.enum(['reviewer', 'local_check', 'other_check']);
export type CrGateValidatorRole = z.infer<typeof crGateValidatorRoleSchema>;

// Facts captured for one dispatched call. Physical attempts are independent of both budgets.
export const crGateBudgetSummarySchema = z.strictObject({
  physicalCycle: z.number().int().positive(),
  reviewRounds: count,
  roundAllowance: count,
  baseRoundAllowance: count,
  checkFailures: count,
  checkAllowance: count,
});
export type CrGateBudgetSummary = z.infer<typeof crGateBudgetSummarySchema>;
export const crStepKeySchema = z
  .string()
  .max(650)
  .regex(/^(?:cr\/[^/]+|phase:[^/]+\/[^/]+)$/);
export type CrStepKey = z.infer<typeof crStepKeySchema>;

// A workflow step's path, the key of `CrState.rounds` (_plans/activity-data-model.md, "Target
// design"): its levels joined by `/`, outermost first. A CR step is `<stepId>`; a phase is
// `<implementationStepId>/phase-<n>` and a phase's step `<implementationStepId>/phase-<n>/<stepId>`,
// keyed by the phase's NUMBER, never its id, so "Phase 1 · Developer" stays one step across a
// re-plan. Unlike a `crStepKeySchema` key there is no `cr/` or `phase:<id>/` prefix. Built only
// through `roundPathKey`. A step id carries no `~`: a panel seat's `~m<k>` names a seat, not a step.
function isRoundPath(path: string): boolean {
  const levels = path.split('/');
  if (levels.length > 3 || levels.some((level) => level === '' || level.includes('~'))) {
    return false;
  }
  return levels.length === 1 || /^phase-[1-9]\d*$/.test(levels[1] ?? '');
}
export const crRoundPathSchema = z.string().max(650).refine(isRoundPath, 'not a round path');
export type CrRoundPath = z.infer<typeof crRoundPathSchema>;

// The `phase-<n>` level of a round path: the step key a phase has under implementation's round.
export function phaseRoundStepKey(phaseNumber: number): string {
  return `phase-${String(phaseNumber)}`;
}

// The one way to build a round path: a CR step (`{ stepId }`), a phase (`{ stepId, phaseNumber }`,
// `stepId` the implementation step) or a phase's step (`{ stepId, phaseNumber, phaseStepId }`).
// Throws on a path the schema refuses (a `/` or `~` in a step id, a phase number below 1).
export function roundPathKey(path: {
  stepId: string;
  phaseNumber?: number;
  phaseStepId?: string;
}): CrRoundPath {
  if (path.phaseStepId !== undefined && path.phaseNumber === undefined) {
    throw new Error('roundPathKey: a phase step needs its phase number');
  }
  const levels = [path.stepId];
  if (path.phaseNumber !== undefined) levels.push(phaseRoundStepKey(path.phaseNumber));
  if (path.phaseStepId !== undefined) levels.push(path.phaseStepId);
  return crRoundPathSchema.parse(levels.join('/'));
}

export const crActiveExecutionOwnerSchema = z.strictObject({
  workflowId: z.string().min(1).max(2048),
  changeRequestId: id,
  generation: count,
  executionEpoch: count,
  stepKey: crStepKeySchema,
  cycle: z.number().int().positive(),
  activityType: id,
  activityRecordId: id,
  seat: z.strictObject({ kind: z.enum(['single', 'panel_member', 'panel_consolidator']), key: id }),
});
export type CrActiveExecutionOwner = z.infer<typeof crActiveExecutionOwnerSchema>;
export const crActiveExecutionSchema = z.strictObject({
  owner: crActiveExecutionOwnerSchema,
  eligible: z.boolean(),
});
export type CrActiveExecution = z.infer<typeof crActiveExecutionSchema>;

export const crEvidenceRefSchema = z.strictObject({
  kind: z.enum([
    'activity_record',
    'record_bundle',
    'failed_list',
    'ticket',
    'ask',
    'step_in',
    'redo_request',
    'control',
    'event',
    'produced_document',
    'base_conflict',
  ]),
  id,
  field: z.string().min(1).max(150).optional(),
  count: count.optional(),
});
export type CrEvidenceRef = z.infer<typeof crEvidenceRefSchema>;

export const crPanelSeatSchema = z.strictObject({ key: id, agentId: id, recordId: id });
export type CrPanelSeat = z.infer<typeof crPanelSeatSchema>;

// The workflow's progress (one-cr-store 8.4, 8.5) holds no record ids: what a step, a gate and a
// park ran is read from the attempts' placement (`read-cr-state-view.ts`). `CrProgressState` is
// what the workflow and `doc.progress` hold; `CrState` is the API's snapshot of it, the same shape
// with the record ids derived beside it, so the api, the MCP read tools and the web read what they
// always read.
const stepHead = {
  stepIndex: z.number().int().nonnegative(),
  kind: z.enum(['activity', 'gate_cycle', 'child_workflow']),
  statusOnEntry: crStatusSchema,
  activityType: id.nullable(),
  status: z.enum([
    'pending',
    'running',
    'success',
    'failed',
    'blocked',
    'waiting',
    'cancelled',
    'skipped',
  ]),
  cycle: count,
};
// What a person (or the Null agent's stand-in) gave at `integration_review`, kept by the workflow
// from the step's raw result (`retainResult`) and told to `cr_closer` in its input — the one
// source the merge decision reads (`integrationDecisionOf`, core/domain/activity-output.ts). A
// decline keeps its reason, bounded, for the closer's note.
export const crIntegrationDecisionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('approved') }),
  z.strictObject({
    kind: z.literal('declined'),
    comments: z.string().max(CR_INTEGRATION_COMMENTS_MAX).nullable(),
  }),
  z.strictObject({ kind: z.literal('none') }),
]);
export type CrIntegrationDecision = z.infer<typeof crIntegrationDecisionSchema>;

const stepTail = {
  overrideRef: crEvidenceRefSchema.optional(),
  waitingRefs: z.record(id, crEvidenceRefSchema).optional(),
  resultRef: crEvidenceRefSchema.optional(),
  deliveryRecordRef: crEvidenceRefSchema.optional(),
  assuranceLevel: z.number().int().min(1).max(3).optional(),
  assurancePinned: z.boolean().optional(),
  oneWayDoor: z.boolean().optional(),
  plannerPhaseCount: count.optional(),
  activeExecutions: z
    .record(id, crActiveExecutionSchema)
    .refine((entries) => Object.keys(entries).length <= 4)
    .optional(),
  continuationRef: crEvidenceRefSchema.optional(),
  incomingCorrection: z
    .strictObject({ ref: crEvidenceRefSchema, targetKey: crStepKeySchema })
    .optional(),
  integration: crIntegrationDecisionSchema.optional(),
};
export const crProgressStepSchema = z.strictObject({ ...stepHead, ...stepTail });
export type CrProgressStep = z.infer<typeof crProgressStepSchema>;
// The snapshot's step: every attempt it ran in its current entry, oldest first. Its keys in the
// order the state always had them (a reader that digests the snapshot reads the same bytes).
export const crStateStepSchema = z.strictObject({
  ...stepHead,
  recordIds: z.array(id),
  recordBundleRef: crEvidenceRefSchema.nullable().optional(),
  ...stepTail,
});
export type CrStateStep = z.infer<typeof crStateStepSchema>;

const crGateDecisionSchema = z.strictObject({
  recordId: id.nullable(),
  verdict: z.enum(['approved', 'rejected', 'revise', 'completed', 'abandoned']).nullable(),
  status: z.enum(['success', 'failed', 'blocked', 'waiting']),
  byPerson: z.boolean().optional(),
  sourceRef: crEvidenceRefSchema.optional(),
});

const findingBinding = {
  findingId: z.string().min(1).max(400),
  deliveryRecordId: id,
};
export const crFindingDecisionSchema = z.strictObject({
  ...findingBinding,
  decision: z.enum(['require_fix', 'accept_dispute']),
  reason: z.string().trim().min(1).max(2000),
});
export type CrFindingDecision = z.infer<typeof crFindingDecisionSchema>;

const gateHead = {
  findingDecision: crFindingDecisionSchema.optional(),
  findingProtocol: z.literal(2).optional(),
  cycle: z.number().int().positive(),
  at: z.enum(['validators', 'revise', 'exhausted', 'done']),
  reviewRounds: count,
  checkFailures: count,
  roundAllowance: count,
  checkAllowance: count,
  baseRoundAllowance: count.optional(),
  reviewReservedCycle: count.optional(),
  reviewStartedCycle: count.optional(),
  checkFailedCycle: count.optional(),
  exhaustedBudget: z.enum(['review', 'checks']).nullable().optional(),
  exhaustedResumeAt: z.enum(['validators', 'revise']).nullable().optional(),
  decisions: z.record(id, crGateDecisionSchema),
  lastDecisions: z
    .record(id, crGateDecisionSchema.extend({ cycle: z.number().int().positive() }))
    .optional(),
};
const gateTail = {
  failedListRef: crEvidenceRefSchema.nullable(),
  reviewedDeliveriesRef: crEvidenceRefSchema.optional(),
  escalationPublished: z.boolean(),
  mustFixOutstanding: z.boolean(),
  noVerdictRef: crEvidenceRefSchema.nullable(),
  producerPanelSeats: z.array(crPanelSeatSchema),
  outcome: z.enum(['open', 'passed', 'overridden', 'exhausted']),
  overrideRef: crEvidenceRefSchema.nullable(),
  // The cycle its records count from where a design correction kept the gate (its next round is a
  // send-back, yet its records start again there); absent: its entry's first round.
  entryCycle: z.number().int().positive().optional(),
};
export const crProgressGateSchema = z.strictObject({ ...gateHead, ...gateTail });
export type CrProgressGate = z.infer<typeof crProgressGateSchema>;
// The snapshot's gate: the attempts of its current entry (`recordIds`, `accumulatedRecordIds`) and
// its producer's accepted revises (`reviseRecordIds`), oldest first.
export const crStateGateSchema = z.strictObject({
  ...gateHead,
  recordIds: z.array(id),
  accumulatedRecordIds: z.array(id),
  recordBundleRef: crEvidenceRefSchema.nullable().optional(),
  reviseRecordIds: z.array(id),
  ...gateTail,
});
export type CrStateGate = z.infer<typeof crStateGateSchema>;

export const crParkKindSchema = z.enum(CR_PARK_KINDS);
export const crStateInputKindSchema = z.enum(CR_STATE_INPUT_KINDS);
export type CrStateInputKind = z.infer<typeof crStateInputKindSchema>;

const parkHead = {
  finding: z
    .strictObject({
      ...findingBinding,
      obligationId: id,
      problem: z.string().min(1),
      toHold: z.string().min(1),
      response: z.string().min(1),
      reviewerReason: z.string().min(1),
      status: z.enum(['blocked', 'disputed']),
    })
    .optional(),
  beforeDispatch: z.literal(true).optional(),
  id,
  kind: crParkKindSchema,
  cause: z.strictObject({
    kind: z.enum([
      'work',
      'system',
      'person',
      'infrastructure',
      'validation',
      'delivery',
      'unknown',
    ]),
    code: id,
  }),
  reasonRef: crEvidenceRefSchema.nullable(),
  stepKey: crStepKeySchema,
  cycle: z.number().int().positive(),
};
const parkTail = {
  stopSource: stopPointSourceSchema.optional(),
  since: z.iso.datetime(),
  allowedInputs: z.array(crStateInputKindSchema),
  sourceRef: crEvidenceRefSchema.nullable(),
  sourceRefs: z.array(crEvidenceRefSchema).optional(),
  exhaustedBudget: z.enum(['review', 'checks']).optional(),
};
export const crProgressParkSchema = z.strictObject({ ...parkHead, ...parkTail });
export type CrProgressPark = z.infer<typeof crProgressParkSchema>;
// The snapshot's park: the attempts it parked on (the failing ones of its round).
export const crStateParkSchema = z.strictObject({
  ...parkHead,
  recordIds: z.array(id),
  ...parkTail,
});
export type CrStatePark = z.infer<typeof crStateParkSchema>;

const inputBase = {
  id,
  source: crEvidenceRefSchema,
  generation: count,
  parkId: id.nullable(),
  position: z.strictObject({ stepKey: crStepKeySchema.nullable(), cycle: count, seq: count }),
};
export const crStateInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...inputBase,
    ...crFindingDecisionSchema.shape,
    kind: z.literal('decide_finding'),
    by: id,
  }),
  z.strictObject({ ...inputBase, kind: z.literal('resume') }),
  z.strictObject({
    ...inputBase,
    kind: z.literal('grant_rounds'),
    budget: z.enum(['review', 'checks']),
    rounds: z.number().int().positive(),
  }),
  z.strictObject({
    ...inputBase,
    kind: z.literal('override'),
    by: id,
    reasonRef: crEvidenceRefSchema,
  }),
  z.strictObject({
    ...inputBase,
    kind: z.literal('verdict'),
    activityType: id,
    outcome: z.enum(['approved', 'rejected', 'completed', 'abandoned']),
  }),
  z.strictObject({ ...inputBase, kind: z.literal('ask_answer'), askId: id }),
  z.strictObject({ ...inputBase, kind: z.literal('carry_on'), stepInId: id }),
  z.strictObject({
    ...inputBase,
    kind: z.literal('redo'),
    targetStepKey: crStepKeySchema,
    requestId: id,
  }),
  z.strictObject({ ...inputBase, kind: z.literal('stop_release'), epoch: count }),
  z.strictObject({ ...inputBase, kind: z.literal('pause') }),
  z.strictObject({ ...inputBase, kind: z.literal('unpause') }),
  z.strictObject({ ...inputBase, kind: z.literal('cancel') }),
  z.strictObject({ ...inputBase, kind: z.literal('preview_available') }),
  z.strictObject({
    ...inputBase,
    kind: z.literal('session_cap'),
    activityType: id,
    sessionId: id,
    reason: z.enum(['budget', 'max_turns', 'gate_defect']),
  }),
  z.strictObject({ ...inputBase, kind: z.literal('step_in'), stepInId: id }),
]);
export type CrStateInput = z.infer<typeof crStateInputSchema>;

export const crProgressStateSchema = z.strictObject({
  designCorrectionHistoryRef: crEvidenceRefSchema.optional(),
  designCorrection: z
    .strictObject({
      ref: crEvidenceRefSchema,
      stage: z.enum(['retained', 'prepared', 'reopened']),
      generation: count,
      executionEpoch: count,
      originGateKey: crStepKeySchema,
      targetKeys: z.array(crStepKeySchema).min(1).max(20),
      progress: z
        .record(
          crStepKeySchema,
          z.strictObject({
            stage: z.enum(['pending', 'delivered', 'resolved', 'overridden']),
            reviewGateKey: crStepKeySchema,
            minimumReviewCycle: z.number().int().positive(),
            deliveryRef: crEvidenceRefSchema.optional(),
            reviewRefs: z.array(crEvidenceRefSchema).max(20).optional(),
            overrideRef: crEvidenceRefSchema.optional(),
          }),
        )
        .refine((entries) => Object.keys(entries).length <= 20)
        .optional(),
      previousRef: crEvidenceRefSchema.optional(),
    })
    .optional(),
  crId: id,
  schemaVersion: z.literal(CR_STATE_SCHEMA_VERSION),
  generation: count,
  executionEpoch: count,
  seq: count,
  correlationId: id,
  definitionHash: z.string().max(100).nullable(),
  lifecycle: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('draft') }),
    z.strictObject({ kind: z.literal('active') }),
    z.strictObject({
      kind: z.literal('terminal'),
      outcome: z.enum(['completed', 'failed', 'cancelled']),
      at: z.iso.datetime(),
      evidenceRefs: z.array(crEvidenceRefSchema),
      retiredParkRef: crEvidenceRefSchema.nullable(),
    }),
  ]),
  position: z.strictObject({
    crStepKey: crStepKeySchema.nullable(),
    crStepIndex: z.number().int().min(-1),
    phaseId: id.nullable(),
    phaseIndex: z.number().int().min(-1),
    phaseStepKey: crStepKeySchema.nullable(),
    phaseStepIndex: z.number().int().min(-1),
    activityType: id.nullable(),
    cycle: count,
    gateAt: z.enum(['validators', 'revise', 'exhausted', 'done']).nullable(),
  }),
  steps: z.record(crStepKeySchema, crProgressStepSchema),
  // The run this state is progress for (_plans/activity-data-model.md): 1 on a first start, the
  // next on every start-over; a mid-step redo, a resume and a later-step recovery keep it. Absent
  // on every state written before run history.
  run: z.number().int().positive().optional(),
  // Round counters, one per workflow step that began a cycle of work in this run, keyed by its
  // round path (`roundPathKey`): bumped on the step's first entry, each new gate cycle and each
  // re-entry after a redo; numbered 1, 2, … per step and never reset inside a run. History, not
  // budget: a redo resets the step's `cycle` but `clearSuffix` / `resetStep` NEVER touch `rounds`;
  // only a start-over (a new `run`) empties it. Absent on every state written before run history.
  rounds: z.record(crRoundPathSchema, z.number().int().positive()).optional(),
  // The redo request that last reset a step (a round path) in this run, and the generation it was
  // applied in: the next round that step opens at cycle 1 is that redo's (`openedBy: 'redo'` with
  // this request). Written when the workflow applies a redo; dropped when the step's next round is
  // a send-back or a reset without a request (a design correction); an entry from an earlier
  // generation is stale (a later-step recovery reset the step since). Emptied with `rounds`.
  roundRedos: z
    .record(crRoundPathSchema, z.strictObject({ requestId: id, generation: count }))
    .optional(),
  gates: z.record(crStepKeySchema, crProgressGateSchema),
  phases: z.array(
    z.strictObject({
      id,
      number: z.number().int().positive(),
      name: z.string().min(1).max(300),
      description: z.string().max(3000).nullable(),
      status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'blocked', 'cancelled']),
    }),
  ),
  panels: z.record(
    z.string().min(1).max(700),
    z.strictObject({
      stepKey: crStepKeySchema,
      cycle: z.number().int().positive(),
      seats: z.array(crPanelSeatSchema),
    }),
  ),
  counters: z.record(
    crStepKeySchema,
    z.strictObject({ continuations: count, interruptResumes: count, retries: count }),
  ),
  park: crProgressParkSchema.nullable(),
  inputs: z.array(crStateInputSchema),
  rejected: z
    .array(
      z.strictObject({
        inputId: id,
        source: crEvidenceRefSchema,
        reason: z.enum([
          'generation_mismatch',
          'park_mismatch',
          'position_mismatch',
          'kind_not_allowed',
          'terminal',
          'source_conflict',
          'exhausted_requires_grant',
          'wrong_source',
          'wrong_stop',
        ]),
        atSeq: count,
      }),
    )
    .max(CR_STATE_REJECTED_LIMIT),
  control: z.strictObject({
    paused: z.boolean(),
    pausedSince: z.iso.datetime().nullable(),
    stop: z.strictObject({
      at: crStepKeySchema.nullable(),
      passed: z.boolean(),
      epoch: count,
      releaseRef: crEvidenceRefSchema.nullable(),
    }),
  }),
  delivery: z.strictObject({
    pr: z.strictObject({ url: z.url(), number: z.number().int().positive().nullable() }).nullable(),
    closeRecordRef: crEvidenceRefSchema.nullable(),
    mergeRecordRef: crEvidenceRefSchema.nullable(),
  }),
});
export type CrProgressState = z.infer<typeof crProgressStateSchema>;

// The API's snapshot of the progress (8.5): the same shape, with each step's, gate's and the park's
// record ids derived from the attempts' placement.
export const crStateSchema = crProgressStateSchema.extend({
  steps: z.record(crStepKeySchema, crStateStepSchema),
  gates: z.record(crStepKeySchema, crStateGateSchema),
  park: crStateParkSchema.nullable(),
});
export type CrState = z.infer<typeof crStateSchema>;
export type CrStateRejected = CrState['rejected'][number];

const STEP_RECORD_FIELDS = ['recordIds', 'recordBundleRef'] as const;
const GATE_RECORD_FIELDS = [
  'recordIds',
  'accumulatedRecordIds',
  'recordBundleRef',
  'reviseRecordIds',
] as const;

function without<T extends object>(value: T, fields: readonly string[]): T {
  const copy = { ...value };
  for (const field of fields) Reflect.deleteProperty(copy, field);
  return copy;
}

// The progress a snapshot (or a progress) stands for: its record ids left out — what every write
// of the progress takes, so a caller that read the snapshot writes back only the progress.
export function progressOfState(state: CrState | CrProgressState): CrProgressState {
  return {
    ...state,
    steps: Object.fromEntries(
      Object.entries(state.steps).map(([key, step]) => [key, without(step, STEP_RECORD_FIELDS)]),
    ),
    gates: Object.fromEntries(
      Object.entries(state.gates).map(([key, gate]) => [key, without(gate, GATE_RECORD_FIELDS)]),
    ),
    park: state.park === null ? null : without(state.park, ['recordIds']),
  };
}
