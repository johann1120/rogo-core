// The parts of a level record (plan-review-on-the-shared-doer-reviewer-base 2.2): what a doer
// promises its reviewer (`DoerDelivery`), what a reviewer gives back (`ReviewerVerdict`), each part
// one top-level key of the record, named as in the contract (`_plans/design-review-rework/
// doer-reviewer-inventory.md` §2–§4, the "2.2 decisions" block of the plan).
//
// The layout, by side (a key in parentheses is optional; the reader reads its absence as empty):
//
//   both      shape, summary, contractId  the envelope (`BaseActivityOutput`; `contractId` keys
//                                         the stored schema)
//             identity                    side, record id, level, activity type, step key, phase,
//                                         cycle — the framework's
//             payload                     the level's own submit — its contract's
//             (documentConformance)       its answers to the documents — the obligation step's
//             (claims)                    the claims it stated, with the verifier's verdicts
//             delivered                   `documents` (+ a worktree-writing doer's `deliveredTree`
//                                         and the exclusion set it was taken with, `treeExclusion`,
//                                         + a doer's `payloadDigest`, the writer's fingerprint of
//                                         its payload, + a pair's declared delivered fields)
//             (forWorkflow)               the facts later steps route on — the contract's
//             (run)                       degraded, panel, validation, validation record, budget
//                                         continuation — the framework's
//   doer      (upstream)                  the `{ level, recordId }` it was built on (Phase 3)
//             (obligations)               its ledger, and the parts a revise changed out of
//                                         bounds (`outOfBounds`, re-owed answers)
//             (carriedAnswers)            the documentConformance part's revise stamp: the answers
//                                         a revise carried from its base unchanged
//             (checks)                    every recorded check's result — the doer's gate
//             (revise)                    its revise input: the plan-sourced failed entries
//   reviewer  (reviewed)                  the delivery it judged (Phase 4)
//             decision, (comments)        its verdict — the gate interpreter reads both
//             (attestations)              `upstreamConformance`, `attestedLedgers`,
//                                         `claimsNotDelivered`, `carriedConfirms`
//             (failedList), (gateFailedList)  the failed list; PRESENT means stamped: an
//                                         absent `failedList` sends a person's comments instead
//                                         (`failedListOfRound`), so absence is kept, never filled
//
// A pair adds its extension parts (`DeliveryExtension`, declared once per contract in
// `delivery-declarations.ts`), each a top-level key of its own with its schema. The record's own
// keys (`DELIVERY_RECORD_KEYS`: draft, ticket, person-verdict, hosted-session) are not the
// delivery's: the reader passes them through untouched.
//
// Pure: zod and the wire schemas only — the web and the run audit read through it too.

import { z } from 'zod';
import { crCheckWaiverSchema, crSubmissionBindingSchema } from '../change-requests/check-waiver.js';
import {
  claimVerdictSchema,
  deliveredClaimChallengeSchema,
} from '../change-requests/claim-verdicts.js';
import { designDepthSchema } from '../change-requests/design/triage.js';
import { panelOutputSchema } from '../change-requests/panel.js';
import { completionRemedySchema } from './completion-assessment.js';
import { upstreamRefSchema } from './delivery-references.js';

export {
  type StepSourceRef,
  stepSourceRefSchema,
  type UpstreamRef,
  upstreamRefSchema,
} from './delivery-references.js';

import { documentConformanceSchema, upstreamConformanceSchema } from './documents.js';
import { obligationLedgerSchema } from './obligations.js';

// ── sides and keys ───────────────────────────────────────────────────────────

export const DELIVERY_SIDES = ['doer', 'reviewer'] as const;
export const deliverySideSchema = z.enum(DELIVERY_SIDES);
export type DeliverySide = z.infer<typeof deliverySideSchema>;

/** The envelope every activity output carries (`BaseActivityOutput` + the stored schema's key). */
export const DELIVERY_ENVELOPE_KEYS = ['shape', 'summary', 'contractId'] as const;

/** A doer record's base parts, in the order the writer writes them. */
export const DOER_PART_KEYS = [
  'identity',
  'upstream',
  'payload',
  'completion',
  'obligations',
  'documentConformance',
  'carriedAnswers',
  'claims',
  'checks',
  'delivered',
  'forWorkflow',
  'run',
  'revise',
] as const;
export type DoerPartKey = (typeof DOER_PART_KEYS)[number];

/** A reviewer record's base parts, in the order the writer writes them. */
export const REVIEWER_PART_KEYS = [
  'identity',
  'reviewed',
  'payload',
  'completion',
  'decision',
  'comments',
  'documentConformance',
  'claims',
  'attestations',
  'failedList',
  'gateFailedList',
  'delivered',
  'forWorkflow',
  'run',
] as const;
export type ReviewerPartKey = (typeof REVIEWER_PART_KEYS)[number];

/**
 * The record's own keys — written beside the delivery by the draft, the ticket, the person's
 * verdict, the reconciler and the hosted session (inventory §4) — never by the writer. The reader
 * passes them through untouched, in either layout.
 */
export const DELIVERY_RECORD_KEYS = [
  // The draft state (`draft-state.ts`, `build-config.ts`, the architect's own draft).
  'toolCalls',
  'findings',
  'rejections',
  'submitted',
  'panelDisposition',
  'deliverablePreview',
  'decisions',
  'contradictionFlags',
  // An intake session's draft state.
  'askedQuestions',
  'ridHighWater',
  'factSheet',
  // A human task's placeholder (`human-loop.ts`).
  'ticketId',
  'waitingFor',
  'prompt',
  // The person's verdict (`project-verdict.ts`); its `comments` is the decision part's key on a
  // reviewer record and the record's own on a doer's.
  'outcome',
  'resolvedAt',
  'resolvedByUserId',
  // The reconciler's projection, the ticket decision, the hosted session's result.
  'deliverable',
  'ticketDecision',
  'sessionResult',
  // A pre-contract output's own fields (`review_decision`, `auto_approved`, `raw`).
  'issues',
  'reason',
  'rawOutput',
  'error',
] as const;
export type DeliveryRecordKey = (typeof DELIVERY_RECORD_KEYS)[number];

/** The record keys a doer record also keeps as its own: a person's comments on a doer step. */
export const DOER_ONLY_RECORD_KEYS = ['comments'] as const;

// ── the parts' schemas ───────────────────────────────────────────────────────

/** Who delivered it: the framework's part. `side` comes from the declaration. */
export const deliveryIdentitySchema = z.strictObject({
  side: deliverySideSchema,
  recordId: z.string().min(1).optional(),
  levelId: z.string().min(1).optional(),
  activityType: z.string().min(1).optional(),
  stepKey: z.string().min(1).optional(),
  phaseId: z.string().min(1).nullable().optional(),
  cycle: z.number().int().min(1).optional(),
});
export type DeliveryIdentityRecord = z.infer<typeof deliveryIdentitySchema>;

/** One ancestor delivery a level was built on, by its accepted record id (Phase 3). */

/** A part a revise changed outside its failed list's bound (`revise-scope-rule.ts`). */
export const outOfBoundsPartSchema = z.looseObject({
  part: z.string(),
  entries: z.array(z.string()),
  reason: z.string(),
  reowes: z.array(z.string()),
});
export type OutOfBoundsPart = z.infer<typeof outOfBoundsPartSchema>;

/** The doer's obligations: its stamped ledger and the answers a revise re-owes. */
export const deliveryObligationsSchema = z.strictObject({
  ledger: obligationLedgerSchema.optional(),
  outOfBounds: z.array(outOfBoundsPartSchema).optional(),
});

/**
 * A row of `documentConformance` as stored: stamped with what the conformance rule checked
 * (`verified`), read by the fields every reader keys on — the submit's own limits
 * (`documentConformanceSchema`) are the gate's, and a row stored under older ones still reads.
 */
export const deliveredConformanceRowSchema = z.looseObject({
  documentId: z.string().min(1),
  status: documentConformanceSchema.shape.status,
  items: z.array(z.looseObject({ n: z.number() })).optional(),
});
export type DeliveredConformanceRow = z.infer<typeof deliveredConformanceRowSchema>;

/** The answers a revise carried from its base unchanged (`revise-carry.ts`). */
export const carriedAnswersSchema = z.looseObject({
  from: z.string(),
  obligations: z.array(z.string()),
  droppedDocuments: z.array(z.string()).optional(),
});
export type CarriedAnswers = z.infer<typeof carriedAnswersSchema>;

export const deliveryClaimsSchema = z.array(claimVerdictSchema.loose());

/** One item a check looked at (`doer-reviewer/check.ts` `CheckItem`). */
export const recordedCheckItemSchema = z.looseObject({
  kind: z.enum(['obligation', 'part']),
  id: z.string(),
  outcome: z.enum(['clear', 'flagged', 'not_checked', 'waived']),
  codes: z.array(z.string()).optional(),
});

/**
 * One check's recorded result (`doer-reviewer/recorded-checks.ts` `RecordedCheck`): every item it
 * looked at, clear ones included, and its typed findings (plan-review-on-the-shared-doer-reviewer-
 * base 4.1). `findings` is absent on a record saved before a check's full result was kept — such a
 * result reads `not_checked` (`savedCheckOf`, the legacy rule in `delivery-legacy.ts`).
 */
export const recordedCheckSchema = z.looseObject({
  applicability: z
    .enum(['applicable', 'not_yet_required', 'not_applicable', 'unavailable'])
    .optional(),
  waiver: crCheckWaiverSchema.optional(),
  waiverBinding: crSubmissionBindingSchema.optional(),
  originalItems: z.array(recordedCheckItemSchema).optional(),
  checkId: z.string(),
  describe: z.string(),
  mode: z.enum(['blocking', 'advisory']),
  codes: z.array(z.string()),
  items: z.array(recordedCheckItemSchema),
  findings: z.array(z.unknown()).optional(),
});
export type RecordedCheckRecord = z.infer<typeof recordedCheckSchema>;

// What `recordedChecksIn` keeps of a stored entry: the four fields it tests, nothing more.
export const recordedCheckShapeSchema = z.looseObject({
  checkId: z.string(),
  describe: z.string(),
  codes: z.array(z.unknown()),
  items: z.array(z.unknown()),
});

/** What every delivery delivered: the documents written. Pairs add their own fields. */
export const DELIVERED_BASE_SHAPE = {
  documents: z.array(z.string()),
  // A worktree-writing doer's tree, as the executor snapshot it before closing the record.
  deliveredTree: z.string().min(1).optional(),
  // The exclusion set `deliveredTree` was taken with (plan-review-on-the-shared-doer-reviewer-base
  // 4.3): the delivery-only paths left out of it, by the name of the set (`apps/api` `core/domain/
  // delivery-only-paths.ts`). Absent on a tree taken before the set existed: such a tree is never
  // compared with the tree a reviewer is dispatched on — its staleness is not checked.
  treeExclusion: z.string().min(1).optional(),
  // A doer's payload fingerprint (plan-review-on-the-shared-doer-reviewer-base 3.3): the payload's
  // digest as the writer parsed it (`payloadDigest`, its stored schema's read — what a reader of
  // the payload computes). A reader compares saved with saved; a record written before it has
  // none, and its digest is computed from the payload as before.
  payloadDigest: z.string().min(1).optional(),
};

export const assuranceLevelValueSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

/** The facts later steps route on (`STEP_OUTPUT_FIELDS` and the activities' own). */
export const forWorkflowSchema = z.strictObject({
  assuranceLevel: assuranceLevelValueSchema.optional(),
  assuranceLevelPinned: z.boolean().optional(),
  oneWayDoor: z.boolean().optional(),
  depth: designDepthSchema.optional(),
  plannerPhaseCount: z.number().int().min(0).optional(),
  // A final fix's stop request: why the fix cannot be made without changing the design.
  needsDesignChange: z.string().min(1).optional(),
  // What the run was told, so a revise of it is told the same (`revise-base.ts`).
  toldParameters: z.record(z.string(), z.unknown()).optional(),
});
export type ForWorkflow = z.infer<typeof forWorkflowSchema>;
export const FOR_WORKFLOW_FIELDS = [
  'assuranceLevel',
  'assuranceLevelPinned',
  'oneWayDoor',
  'depth',
  'plannerPhaseCount',
  'needsDesignChange',
  'toldParameters',
] as const satisfies readonly (keyof ForWorkflow)[];

/** System state of the run that delivered it: the framework's part. */
export const runPartSchema = z.strictObject({
  findingProtocol: z.literal(2).optional(),
  degraded: z.boolean().optional(),
  panel: panelOutputSchema.loose().optional(),
  validation: z.record(z.string(), z.unknown()).optional(),
  validationRecord: z.record(z.string(), z.unknown()).optional(),
  budgetContinuation: z.record(z.string(), z.unknown()).optional(),
  budgetContinuationCheckpoint: z.record(z.string(), z.unknown()).optional(),
  budgetContinuationBaseline: z.record(z.string(), z.unknown()).optional(),
});
export type RunPart = z.infer<typeof runPartSchema>;
export const RUN_FIELDS = [
  'findingProtocol',
  'degraded',
  'panel',
  'validation',
  'validationRecord',
  'budgetContinuation',
  'budgetContinuationCheckpoint',
  'budgetContinuationBaseline',
] as const satisfies readonly (keyof RunPart)[];

export const findingOriginSchema = z.strictObject({
  protocol: z.literal(2),
  recordId: z.string().min(1),
  findingId: z.string().min(1),
  id: z.string().min(1).max(400),
  predecessor: z.string().min(1).optional(),
  reopens: z.string().min(1).max(400).optional(),
});

/**
 * One failed-list entry (`review-protocol/failed-list.ts` `FailedEntry`), told apart by `source`.
 * Read loosely: an entry grew fields over time (`file`, `target`).
 */
export const failedEntrySchema = z.discriminatedUnion('source', [
  z.looseObject({
    source: z.literal('plan'),
    phaseId: z.string(),
    stepId: z.string(),
    deliveryRecordId: z.string(),
    reason: z.string(),
    files: z.array(z.string()),
  }),
  z.looseObject({
    source: z.literal('reviewer'),
    origin: findingOriginSchema.optional(),
    files: z.array(z.string()).optional(),
    problem: z.string().optional(),
    reviewer: z.string(),
    producer: z.string(),
    // Null: a defect the reviewer established on its own evidence, with no written obligation
    // behind it; `basis` then says what it rests on.
    obligationId: z.string().nullable(),
    basis: z.enum(['requirement', 'regression']).optional(),
    ledgerDigest: z.string().nullable(),
    deliveryRecordId: z.string().nullable(),
    reason: z.string(),
    toHold: z.string().nullable(),
    anchor: z.string().nullable(),
    findingId: z.string().nullable(),
    file: z.string().optional(),
    target: z.string().optional(),
  }),
  z.looseObject({
    source: z.literal('verifier'),
    reviewer: z.string(),
    recordId: z.string().nullable(),
    output: z.string(),
    files: z.array(z.string()),
    completion: z
      .strictObject({
        assessmentDigest: z.string().min(1),
        action: completionRemedySchema,
      })
      .optional(),
  }),
  z.looseObject({
    source: z.literal('person'),
    reviewer: z.string(),
    recordId: z.string().nullable(),
    comment: z.string(),
    anchor: z.string().nullable(),
    toHold: z.string().nullable(),
  }),
]);
export type FailedEntryRecord = z.infer<typeof failedEntrySchema>;

/** The doer's revise input: the plan-sourced failed entries it was handed (`reviseFailedList`). */
export const revisePartSchema = z.strictObject({
  failedList: z.array(failedEntrySchema),
});

/**
 * The delivery a verdict judged (Phase 4): its record id, its `delivered` digest, its upstream. An
 * aggregate's (the final review, plan-review-on-the-shared-doer-reviewer-base 5.5) also names the
 * whole change request's tree it was dispatched on (`tree`); its `upstream` is every phase's
 * delivery by id and, from its second round, the change-request-scope fix (`recordId`).
 */
export const reviewedPartSchema = z.strictObject({
  recordId: z.string().min(1).nullable(),
  delivered: z.string().min(1).nullable(),
  upstream: z.array(upstreamRefSchema),
  tree: z.string().min(1).optional(),
});
export type ReviewedPart = z.infer<typeof reviewedPartSchema>;

/** A confirm a reviewer carried from an earlier round and did not attest again (`recheck.ts`). */
export const carriedConfirmSchema = z.looseObject({
  producer: z.string(),
  obligationId: z.string(),
  fromRecordId: z.string(),
  round: z.number(),
});

/** A producer claim its reviewer owed no attestation for: its document was not delivered to it. */
export const claimNotDeliveredSchema = z.looseObject({
  documentId: z.string(),
  activityType: z.string(),
});

/** The reviewer's attestations per producer list, with the digests it attested. */
/**
 * A reviewer's attestation row as stored (stamped `verified`), read by the fields every reader
 * keys on; the submit's limits (`upstreamConformanceSchema`) are the gate's.
 */
export const attestationRowSchema = z.looseObject({
  documentId: z.string().min(1),
  obligationId: z.string().optional(),
  activityType: z.string().min(1),
  assessment: upstreamConformanceSchema.shape.assessment,
});

export const attestationsPartSchema = z.strictObject({
  upstreamConformance: z.array(attestationRowSchema).optional(),
  attestedLedgers: z.record(z.string(), z.string()).optional(),
  claimsNotDelivered: z.array(claimNotDeliveredSchema).optional(),
  carriedConfirms: z.array(carriedConfirmSchema).optional(),
});
export type AttestationsPart = z.infer<typeof attestationsPartSchema>;
export const ATTESTATION_FIELDS = [
  'upstreamConformance',
  'attestedLedgers',
  'claimsNotDelivered',
  'carriedConfirms',
] as const satisfies readonly (keyof AttestationsPart)[];

export const reviewDecisionValueSchema = z.enum(['approved', 'rejected']);

// The pieces of extension parts several pairs' declarations use.
export const deliverySizeSchema = z.looseObject({
  pages: z.number().min(0),
  characters: z.number().min(0),
  claims: z.number().min(0),
});
export const renderedDocumentsSchema = z.record(z.string(), z.string());
export const designerClaimChallengesSchema = z.array(deliveredClaimChallengeSchema.loose());

// ── extension parts ──────────────────────────────────────────────────────────

/** One part a pair adds to the base: a top-level key of its own, with its schema. */
export interface DeliveryExtensionPart<S extends z.ZodType = z.ZodType> {
  readonly schema: S;
  // The top-level key a record written before the delivery layout kept it under (`escapes` was
  // `escapedFindings`); absent: its own name.
  readonly legacyKey?: string;
  // What the reader gives when the record has none; absent: null.
  readonly empty?: z.input<S>;
}

type PartsShape = Record<string, DeliveryExtensionPart>;
type FieldsShape = Record<string, z.ZodType>;

/**
 * A contract's extension of the base (plan, "Extending the base"): its own parts, its own fields
 * under `delivered`, and how the legacy flat layout spelled its record (for the flat view the
 * pinned prompts are rendered from). It adds; it never changes what a base part means — a name a
 * base part, the envelope or the record already uses is refused.
 */
export interface DeliveryExtension<
  TParts extends PartsShape = PartsShape,
  TDelivered extends FieldsShape = FieldsShape,
> {
  // The contract it extends (`solution_design@1`), and the side that contract is on
  // (`reviewProtocol.side`).
  readonly contractIds: readonly string[];
  readonly side: DeliverySide;
  readonly parts: TParts;
  readonly delivered: TDelivered;
  // Payload fields the legacy layout copied to its top level (`fileChanges`): the flat view
  // restores them from the payload, the reader drops the copy.
  readonly flatCopies: readonly string[];
  // The legacy record's top-level key order as its contract's `toOutput` wrote it; the flat view
  // writes these first, then the rest in the engine's order (`LEGACY_ENGINE_ORDER`).
  readonly flatOrder: readonly string[];
}

/** The values an extension's parts hold, as the reader gives them. */
export type ExtensionPartValues<TParts extends PartsShape> = {
  readonly [K in keyof TParts]: z.input<TParts[K]['schema']> | null;
};

/** The fields an extension adds under `delivered`, as the reader gives them. */
export type ExtensionDeliveredValues<TDelivered extends FieldsShape> = {
  readonly [K in keyof TDelivered]?: z.input<TDelivered[K]>;
};

const BASE_DELIVERED_FIELDS = new Set(Object.keys(DELIVERED_BASE_SHAPE));

/**
 * The top-level keys the flat legacy layout spelled the base parts with — what a legacy record's
 * base part is read from, so no extension part may be named or read by one.
 */
export const LEGACY_BASE_KEYS = [
  'documents',
  'deliveredTree',
  'obligationLedger',
  'outOfBounds',
  'claimVerdicts',
  'reviseFailedList',
  'structuredVerdict',
  ...FOR_WORKFLOW_FIELDS,
  ...RUN_FIELDS,
  ...ATTESTATION_FIELDS,
] as const;

/** Every key the base layout of a side already uses: the envelope, its parts, the record's. */
export function reservedKeysOf(side: DeliverySide): ReadonlySet<string> {
  return new Set<string>([
    ...DELIVERY_ENVELOPE_KEYS,
    ...(side === 'doer' ? DOER_PART_KEYS : REVIEWER_PART_KEYS),
    ...DELIVERY_RECORD_KEYS,
    ...(side === 'doer' ? DOER_ONLY_RECORD_KEYS : []),
    ...LEGACY_BASE_KEYS,
  ]);
}

/**
 * A contract's extension, checked once where it is declared: no part may take a key the base, the
 * envelope or the record already uses, nor two parts the same legacy key; no delivered field may
 * take a base delivered field's name.
 */
export function defineDeliveryExtension<
  TParts extends PartsShape = Record<never, never>,
  TDelivered extends FieldsShape = Record<never, never>,
>(extension: {
  contractIds: readonly string[];
  side: DeliverySide;
  parts?: TParts;
  delivered?: TDelivered;
  flatCopies?: readonly string[];
  flatOrder?: readonly string[];
}): DeliveryExtension<TParts, TDelivered> {
  const parts = extension.parts ?? ({} as TParts);
  const delivered = extension.delivered ?? ({} as TDelivered);
  const reserved = reservedKeysOf(extension.side);
  const legacyKeys = new Set<string>();
  for (const [name, part] of Object.entries(parts)) {
    if (reserved.has(name)) {
      throw new Error(`delivery extension: part '${name}' takes a key the base layout uses`);
    }
    const legacy = part.legacyKey ?? name;
    if (legacyKeys.has(legacy) || reserved.has(legacy)) {
      throw new Error(`delivery extension: part '${name}' reads a legacy key already read`);
    }
    legacyKeys.add(legacy);
  }
  for (const name of Object.keys(delivered)) {
    if (BASE_DELIVERED_FIELDS.has(name) || legacyKeys.has(name) || reserved.has(name)) {
      throw new Error(`delivery extension: delivered field '${name}' takes a key already used`);
    }
  }
  return {
    contractIds: extension.contractIds,
    side: extension.side,
    parts,
    delivered,
    flatCopies: extension.flatCopies ?? [],
    flatOrder: extension.flatOrder ?? [],
  };
}

// One per side, built once: the reader keys the schemas it builds for an extension by the
// extension's identity, so a fresh one per call rebuilt and recompiled them on every read.
const BASE_DOER_EXTENSION = defineDeliveryExtension({ contractIds: [], side: 'doer' });
const BASE_REVIEWER_EXTENSION = defineDeliveryExtension({ contractIds: [], side: 'reviewer' });

/** An extension that adds nothing: a contract with no parts of its own. */
export function baseExtension(side: DeliverySide): DeliveryExtension {
  return side === 'doer' ? BASE_DOER_EXTENSION : BASE_REVIEWER_EXTENSION;
}
