// Each level contract's extension of the doer/reviewer base, declared once (plan-review-on-the-
// shared-doer-reviewer-base 2.2, "Extending the base"; the corrected table, inventory §6), and the
// step-output shape of the contracts that are neither doer nor reviewer of a level ("What does not
// use it").
//
// The declarations live here, beside the schemas, because the web and the run audit read records
// by the same declarations the api writes them with; each api contract names its own
// (`core/doer-reviewer/contract.ts`), and a spec holds every registered contract to the one here.
// Keyed by the stored-schema key, `contractId`, which every record carries — never by an activity
// type.
//
// Pure: zod and the wire schemas only.

import { z } from 'zod';

import { designDepthSchema, designTriageRoutingSchema } from '../change-requests/design/triage.js';
import { requestKindSchema } from '../change-requests/intake/assessment.js';
import {
  assuranceLevelValueSchema,
  type DeliveryExtension,
  defineDeliveryExtension,
  deliverySizeSchema,
  designerClaimChallengesSchema,
  failedEntrySchema,
  renderedDocumentsSchema,
} from './delivery-parts.js';

// The legacy layout's envelope order, the start of every contract's `toOutput`.
const HEAD = ['shape', 'summary', 'contractId', 'payload', 'documents'] as const;

const idsSchema = z.array(z.string());

// ── the designer pair ────────────────────────────────────────────────────────

const designerDelivered = { renderedDocuments: renderedDocumentsSchema, size: deliverySizeSchema };

export const experimentSchema = z.looseObject({
  path: z.string(),
  content: z.string(),
  diff: z.string().optional(),
  at: z.string(),
  results: z.array(
    z.looseObject({
      check: z.string(),
      state: z.string(),
      output: z.string().optional(),
      at: z.string(),
    }),
  ),
});
export type Experiment = z.infer<typeof experimentSchema>;
export const experimentsPartSchema = z.array(experimentSchema);

/** The architect (`solution_architect`): the areas it proposes and how much of it is unmapped. */
export const SOLUTION_DESIGN_DELIVERY = defineDeliveryExtension({
  contractIds: ['solution_design@1'],
  side: 'doer',
  parts: {
    proposedAreas: { schema: idsSchema, empty: [] },
    unmappedComponents: { schema: z.number().int().min(0) },
    experiments: { schema: experimentsPartSchema },
  },
  delivered: designerDelivered,
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'depth',
    'oneWayDoor',
    'proposedAreas',
    'unmappedComponents',
    'renderedDocuments',
    'size',
    'experiments',
  ],
});

/** A detailed-design file as the planner places it (`detailedDesignFiles`). */
export const detailedDesignFileFactSchema = z.looseObject({
  path: z.string(),
  status: z.enum(['existing', 'new', 'removed']),
  areas: idsSchema,
});

/** The detailed design: its files and the functional areas it lands in. */
export const DETAILED_DESIGN_DELIVERY = defineDeliveryExtension({
  contractIds: ['detailed_design@1'],
  side: 'doer',
  parts: {
    files: { schema: z.array(detailedDesignFileFactSchema), empty: [] },
    areas: { schema: idsSchema, empty: [] },
  },
  delivered: designerDelivered,
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'depth',
    'files',
    'areas',
    'renderedDocuments',
    'size',
  ],
});

/** The design reviews (architect's and detailed design's): their escapes and claim challenges. */
export const DESIGN_REVIEW_VERDICT = defineDeliveryExtension({
  contractIds: ['design_review@1', 'detailed_design_review@1'],
  side: 'reviewer',
  parts: {
    escapes: { schema: z.array(failedEntrySchema), legacyKey: 'escapedFindings', empty: [] },
    claimChallenges: { schema: designerClaimChallengesSchema, empty: [] },
  },
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'upstreamConformance',
    'claimsNotDelivered',
    'decision',
    'comments',
    'structuredVerdict',
  ],
});

// ── the planner pair ─────────────────────────────────────────────────────────

/** One phase as `PhaseSynthesizer` creates its row. */
export const phaseSpecSchema = z.looseObject({ name: z.string(), description: z.string() });

/** The planner: its phase specs and the requirements no phase covers. */
export const RELEASE_PLAN_DELIVERY = defineDeliveryExtension({
  contractIds: ['release_plan@1'],
  side: 'doer',
  parts: {
    // Absent: one default phase (`PhaseSynthesizer`) — so absent stays null.
    phases: { schema: z.array(phaseSpecSchema) },
    // Absent: plan review reads the planning triage's instead — so absent stays null.
    uncoveredRequirementIds: { schema: idsSchema },
  },
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'phases',
    'uncoveredRequirementIds',
    'toldParameters',
  ],
});

export const PLAN_REVIEW_VERDICT = defineDeliveryExtension({
  contractIds: ['plan_review@1'],
  side: 'reviewer',
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'upstreamConformance',
    'claimsNotDelivered',
    'decision',
    'comments',
  ],
});

// ── the developer pair ───────────────────────────────────────────────────────

/** The developer: the areas it touched, the specs it deferred, a final fix's commit stamp. */
export const DEVELOPER_DELIVERY = defineDeliveryExtension({
  contractIds: ['developer@1'],
  side: 'doer',
  parts: {
    touchedAreas: { schema: idsSchema },
    // Normalised and deduplicated (`deferredSpecsOf`); absent: none deferred.
    deferredSpecs: { schema: idsSchema, empty: [] },
    // The CR-scope final fix's commit, stamped once it is pushed (`final-fix-commit.ts`); `sha`
    // null: the tree held nothing to commit.
    committed: { schema: z.boolean() },
    sha: { schema: z.string().min(1).nullable() },
    branch: { schema: z.string().min(1) },
    functionalAreaCheck: { schema: z.record(z.string(), z.unknown()) },
  },
  flatCopies: ['fileChanges'],
  flatOrder: [
    ...HEAD,
    'fileChanges',
    'deferredSpecs',
    'documentConformance',
    'needsDesignChange',
    'toldParameters',
    'touchedAreas',
    'assuranceLevel',
  ],
});

/** A code review's grounding row (`ReviewEvidence`): the false-success guard counts them. */
export const reviewEvidenceSchema = z.looseObject({
  file: z.string(),
  line: z.number().optional(),
  claim: z.union([z.array(z.string()), z.string()]),
});

/** The code review: its evidence rows and the findings it dropped as inadmissible. */
export const CODE_REVIEW_VERDICT = defineDeliveryExtension({
  contractIds: ['code_review@1'],
  side: 'reviewer',
  parts: {
    evidence: { schema: z.array(reviewEvidenceSchema), empty: [] },
    droppedFindingCount: { schema: z.number().int().min(0) },
  },
  flatOrder: [
    ...HEAD,
    'documentConformance',
    'upstreamConformance',
    'claimsNotDelivered',
    'decision',
    'comments',
    'structuredVerdict',
    'evidence',
    'droppedFindingCount',
  ],
});

/** The final review (`cr_reviewer`): no parts of its own; no documentConformance either. */
export const CR_REVIEW_VERDICT = defineDeliveryExtension({
  contractIds: ['cr_review@1'],
  side: 'reviewer',
  flatOrder: [
    ...HEAD,
    'upstreamConformance',
    'claimsNotDelivered',
    'decision',
    'comments',
    'structuredVerdict',
  ],
});

/** Every level contract's declaration, by the contract id its records carry. */
export const DELIVERY_EXTENSIONS: readonly DeliveryExtension[] = [
  SOLUTION_DESIGN_DELIVERY,
  DETAILED_DESIGN_DELIVERY,
  DESIGN_REVIEW_VERDICT,
  RELEASE_PLAN_DELIVERY,
  PLAN_REVIEW_VERDICT,
  DEVELOPER_DELIVERY,
  CODE_REVIEW_VERDICT,
  CR_REVIEW_VERDICT,
];

const BY_CONTRACT = new Map(
  DELIVERY_EXTENSIONS.flatMap((extension) =>
    extension.contractIds.map((contractId) => [contractId, extension] as const),
  ),
);

/** The declaration a level record's contract registered; undefined for any other contract. */
export function deliveryExtensionOf(contractId: unknown): DeliveryExtension | undefined {
  return typeof contractId === 'string' ? BY_CONTRACT.get(contractId) : undefined;
}

// ── the step-output shape ────────────────────────────────────────────────────

/**
 * A contract that is neither doer nor reviewer of a level: its records keep the flat step-output
 * shape — the envelope, the payload, `documents`, `degraded`, and the fields it hoists, each
 * typed. Read as today (`prior_output` by activity type): they are no level's upstream.
 */
export interface StepOutputDeclaration<TFields extends z.ZodRawShape = z.ZodRawShape> {
  readonly contractId: string;
  readonly fields: TFields;
}

function stepOutput<TFields extends z.ZodRawShape>(
  contractId: string,
  fields: TFields,
): StepOutputDeclaration<TFields> {
  return { contractId, fields };
}

/** An assumption the triage adopted for a requester question (`domain/adopted-assumptions.ts`). */
export const adoptedAssumptionSchema = z.looseObject({
  questionId: z.string(),
  question: z.string(),
  assumption: z.string(),
  raisedBy: z.string(),
});

/** The design triage: the depth, the rigor floor, the one-way door, the assurance and its pin. */
export const DESIGN_TRIAGE_STEP_OUTPUT = stepOutput('design_triage@1', {
  depth: designDepthSchema,
  rigorFloor: designTriageRoutingSchema.shape.rigorFloor,
  oneWayDoor: z.boolean(),
  assuranceLevel: assuranceLevelValueSchema,
  assuranceLevelPinned: z.boolean().optional(),
  adoptedAssumptions: z.array(adoptedAssumptionSchema).optional(),
  // Written by a triage before the area readings moved into the payload; no writer today.
  areaDeclarations: z.array(z.record(z.string(), z.unknown())).optional(),
});

/** The planning triage: the requirements no phase covers. */
export const PLANNING_TRIAGE_STEP_OUTPUT = stepOutput('planning_triage@1', {
  uncoveredRequirementIds: idsSchema,
});

/** The request intake: its assessment under the draft key too, and its hoisted facts. */
export const REQUEST_INTAKE_STEP_OUTPUT = stepOutput('request_intake@1', {
  kind: requestKindSchema,
  verdict: z.string().min(1),
  requirementIds: idsSchema,
  areas: z.array(z.looseObject({ area: z.string() })),
  openQuestions: z.number().int().min(0),
});

/** The change-request intake: its verdict and the change requests it proposes, by key. */
export const CR_INTAKE_STEP_OUTPUT = stepOutput('cr_intake@1', {
  verdict: z.string().min(1),
  changeRequests: idsSchema,
});

/** The base-conflict merge resolution: nothing beyond the envelope. */
export const MERGE_RESOLUTION_STEP_OUTPUT = stepOutput('merge_resolution@1', {});

/** The test determination: the spec files its decision adds or strengthens. */
export const TEST_DETERMINATION_STEP_OUTPUT = stepOutput('test_determination@1', {
  specEdits: z.array(
    z.looseObject({ path: z.string().min(1), status: z.enum(['new', 'existing']) }),
  ),
});

export const STEP_OUTPUT_DECLARATIONS: readonly StepOutputDeclaration[] = [
  DESIGN_TRIAGE_STEP_OUTPUT,
  PLANNING_TRIAGE_STEP_OUTPUT,
  TEST_DETERMINATION_STEP_OUTPUT,
  REQUEST_INTAKE_STEP_OUTPUT,
  CR_INTAKE_STEP_OUTPUT,
  MERGE_RESOLUTION_STEP_OUTPUT,
];

/** The step-output declaration of a non-level contract; undefined for any other. */
export function stepOutputDeclarationOf(contractId: unknown): StepOutputDeclaration | undefined {
  return STEP_OUTPUT_DECLARATIONS.find((declaration) => declaration.contractId === contractId);
}
