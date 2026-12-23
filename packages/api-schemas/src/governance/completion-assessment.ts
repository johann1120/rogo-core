// Wire contract for completion facts. Collection, assessment and routing have separate owners.
import { z } from 'zod';
import { crCheckWaiverSchema, crSubmissionBindingSchema } from '../change-requests/check-waiver.js';

import { upstreamRefSchema } from './delivery-references.js';

export const completionTransitionSchema = z.enum([
  'record_submission',
  'finish_attempt',
  'approve_delivery',
  'close_phase',
  'approve_aggregate',
]);
export const completionSourceSchema = z.enum([
  'requirement',
  'obligation',
  'plan',
  'verification',
  'scope',
  'authorization',
]);
export const completionDeclarationSchema = z.strictObject({
  revision: z.string().min(1),
  sources: z.array(completionSourceSchema),
});
export type CompletionDeclaration = z.infer<typeof completionDeclarationSchema>;

export const completionRouteSchema = z.enum([
  'repair_here',
  'scoped_revise',
  'design_correction',
  'person_correction',
  'environment_recovery',
  'final_fix_design_change',
  'person_acceptance',
]);
export const completionOwnerSchema = z.strictObject({
  level: z.string().min(1),
  recordId: z.string().min(1).nullable(),
  capability: completionRouteSchema,
});

/** Every reusable input is named; null means absent, never a wildcard. */
export const completionBindingSchema = z.strictObject({
  generation: z.number().int().nonnegative().nullable(),
  deliveries: z.array(upstreamRefSchema),
  deliveryDigests: z
    .array(z.strictObject({ recordId: z.string().min(1), digest: z.string().min(1) }))
    .optional(),
  planRevision: z.string().nullable(),
  conditionSetRevision: z.string().min(1).nullable(),
  tree: z.string().nullable(),
  treeExclusion: z.string().nullable(),
  verificationProfile: z.string().nullable(),
  verificationFingerprint: z.string().nullable(),
  verificationDigests: z.record(z.string().max(40), z.string().length(64)).optional(),
  settings: z.string().nullable(),
  commands: z.array(z.string()),
  environment: z.string().nullable(),
});
export const completionConditionSchema = z.strictObject({
  id: z.string().min(1),
  source: z.strictObject({
    kind: completionSourceSchema,
    id: z.string().min(1),
    revision: z.string().min(1),
  }),
  owner: completionOwnerSchema,
  transitions: z.array(completionTransitionSchema),
  proof: z.enum([
    'execution',
    'inspection',
    'analysis',
    'attestation',
    'final_status',
    'authorization',
  ]),
  enforcement: z.enum(['mandatory', 'advisory']),
  admission: z.enum(['existing', 'advisory', 'promoted']),
  unknown: z.enum(['block', 'review']),
  permittedWork: z.array(z.string()),
  requiresInputIdentity: z.boolean().optional(),
});
export const completionEvidenceSchema = z.strictObject({
  verificationDrift: z
    .strictObject({
      kind: z.enum(['environment', 'policy', 'content', 'unknown']),
      fields: z.array(z.string().min(1).max(40)).max(16),
      before: z.string().max(128),
      after: z.string().max(128).nullable(),
    })
    .optional(),
  checkWaiver: z
    .strictObject({
      waiver: crCheckWaiverSchema,
      binding: crSubmissionBindingSchema,
      originalState: z.enum([
        'proved',
        'failed',
        'unavailable',
        'not_yet_required',
        'not_applicable',
        'waived',
      ]),
    })
    .optional(),
  conditionId: z.string().min(1),
  sourceRecordId: z.string().min(1).nullable(),
  receiptId: z.string().min(1).nullable(),
  state: z.enum([
    'proved',
    'failed',
    'unavailable',
    'not_yet_required',
    'not_applicable',
    'waived',
  ]),
  attribution: z.enum(['candidate', 'baseline', 'environment', 'timeout', 'unknown', 'none']),
  reason: z.string(),
  binding: completionBindingSchema,
});
export const completionAuthorizationSchema = z.strictObject({
  id: z.string().min(1),
  actor: z.string().min(1),
  reason: z.string().min(1),
  kind: z.enum(['check_waiver', 'gate_override', 'closer_acceptance']),
  transition: completionTransitionSchema,
  targetAttempt: z.string().min(1),
  conditionIds: z.array(z.string().min(1)).min(1),
  binding: completionBindingSchema,
  subjectDigest: z.string().min(1).optional(),
});
export const completionActionSchema = z.strictObject({
  reasonId: z.string().min(1),
  conditionId: z.string().min(1),
  owner: completionOwnerSchema,
  permittedWork: z.array(z.string()),
  evidence: completionEvidenceSchema.nullable(),
});
export const completionRemedySchema = completionActionSchema.omit({ evidence: true }).extend({
  verificationDrift: completionEvidenceSchema.shape.verificationDrift,
});
export const completionReviewReasonSchema = z.strictObject({
  assessmentDigest: z.string().min(1),
  targetAttempt: z.string().min(1).nullable(),
  action: completionActionSchema,
  source: completionConditionSchema.shape.source.optional(),
});
export const completionSettlementSchema = z
  .strictObject({
    conditionId: z.string().min(1),
    sourceAssessmentDigest: z.string().min(1).nullable(),
    authorization: completionAuthorizationSchema.nullable(),
    legacyControl: z
      .strictObject({
        controlId: z.string().min(1),
        actor: z.string().min(1),
        reason: z.string().min(1),
        phaseId: z.string().min(1),
        sourceRecordId: z.string().min(1),
        targetAttempt: z.null(),
      })
      .optional(),
    originalEvidence: completionEvidenceSchema.nullable(),
  })
  .refine(
    (entry) =>
      entry.authorization === null
        ? entry.legacyControl !== undefined && entry.sourceAssessmentDigest === null
        : entry.legacyControl === undefined && entry.sourceAssessmentDigest !== null,
    {
      message:
        'A settlement names either a bound authorization or an explicitly unbound applied legacy control',
    },
  );
export const completionAssessmentInputSchema = z.strictObject({
  transition: completionTransitionSchema,
  targetAttempt: z.string().min(1).nullable(),
  binding: completionBindingSchema,
  conditions: z.array(completionConditionSchema),
  evidence: z.array(completionEvidenceSchema),
  authorizations: z.array(completionAuthorizationSchema),
  settlements: z.array(completionSettlementSchema).optional(),
});
export const completionAssessmentSchema = z.strictObject({
  transition: completionTransitionSchema,
  targetAttempt: z.string().min(1).nullable(),
  binding: completionBindingSchema,
  inputDigest: z.string().min(1),
  subjectDigest: z.string().min(1).optional(),
  eligible: z.boolean(),
  unresolved: z.array(completionActionSchema),
  advisory: z.array(completionActionSchema),
  authorizations: z.array(completionAuthorizationSchema),
  settlements: z.array(completionSettlementSchema).optional(),
  // Absent on earlier receipts. Current writers retain the complete assessed fact set.
  conditions: z.array(completionConditionSchema).optional(),
  evidence: z.array(completionEvidenceSchema).optional(),
});

export const completionExecutionDispositionSchema = z.enum([
  'repair_here',
  'handoff_incomplete',
  'execution_unavailable',
]);
export const completionHandoffSchema = z.strictObject({
  kind: z.literal('handoff_incomplete'),
  assessment: completionAssessmentSchema.refine(
    (assessment) => !assessment.eligible && assessment.unresolved.length > 0,
    'An incomplete handoff must retain an unresolved mandatory condition',
  ),
});
export const completionPartSchema = z
  .strictObject({
    assessments: z.array(completionAssessmentSchema),
    handoff: completionHandoffSchema.optional(),
    current: z.string().min(1).optional(),
    externalSourceAssessments: z
      .array(
        z.strictObject({
          source: completionSourceSchema,
          recordId: z.string().min(1),
          inputDigest: z.string().min(1),
        }),
      )
      .optional(),
    sourceAssessments: z
      .array(z.strictObject({ source: completionSourceSchema, inputDigest: z.string().min(1) }))
      .optional(),
  })
  .refine(
    (part) =>
      part.current === undefined ||
      part.assessments.some((assessment) => assessment.inputDigest === part.current),
    {
      message: 'The current completion assessment must name a saved input digest',
    },
  )
  .refine(
    (part) => {
      const pointers = part.sourceAssessments ?? [];
      return (
        new Set(pointers.map((entry) => entry.source)).size === pointers.length &&
        pointers.every((pointer) =>
          part.assessments.some(
            (assessment) =>
              assessment.inputDigest === pointer.inputDigest &&
              assessment.conditions?.some((condition) => condition.source.kind === pointer.source),
          ),
        )
      );
    },
    { message: 'Each source must name one saved assessment containing that source' },
  )
  .refine(
    (part) =>
      new Set((part.externalSourceAssessments ?? []).map((pointer) => pointer.source)).size ===
      (part.externalSourceAssessments ?? []).length,
    { message: 'Each external source names one explicit saved receipt' },
  );

export type CompletionTransition = z.infer<typeof completionTransitionSchema>;
export type CompletionSource = z.infer<typeof completionSourceSchema>;
export type CompletionRoute = z.infer<typeof completionRouteSchema>;
export type CompletionBinding = z.infer<typeof completionBindingSchema>;
export type CompletionCondition = z.infer<typeof completionConditionSchema>;
export type CompletionEvidence = z.infer<typeof completionEvidenceSchema>;
export type CompletionAuthorization = z.infer<typeof completionAuthorizationSchema>;
export type CompletionAction = z.infer<typeof completionActionSchema>;
export type CompletionRemedy = z.infer<typeof completionRemedySchema>;
export type CompletionReviewReason = z.infer<typeof completionReviewReasonSchema>;
export type CompletionSettlement = z.infer<typeof completionSettlementSchema>;
export type CompletionAssessmentInput = z.infer<typeof completionAssessmentInputSchema>;
export type CompletionAssessment = z.infer<typeof completionAssessmentSchema>;
export type CompletionHandoff = z.infer<typeof completionHandoffSchema>;
export type CompletionPart = z.infer<typeof completionPartSchema>;
