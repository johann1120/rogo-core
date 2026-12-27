// Change request intake's proposal (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): what the analyst submits for the person to approve — a verdict,
// the work item as understood, the change requests it would take, the
// decisions made shaping them, the kind's own notes and, for an Epic, its
// plan. Each proposed change request is shaped exactly as an intake inside a
// CR shaped its assessment (requirements, scope, areas, constraints, open
// questions, smells), because approving hands each CR that result.
//
// The Epic's plan stays at the Epic's altitude (`high-level-design.md`): no
// file paths, class names, APIs or code. Those are each change request's.

import { z } from 'zod';

import { facts } from '../../shared/common.js';
// A "Done when" line of the work item, numbered as intake froze it: DW1, DW2…
import { doneWhenIdSchema } from '../../work-tracking/work-items/change-requests.js';
import { componentKindSchema, epicHighLevelDesignSchema } from '../design/high-level-design.js';
import {
  assessmentAreaSchema,
  assessmentConstraintSchema,
  assessmentOpenQuestionSchema,
  assessmentRequirementSchema,
  assessmentScopeSchema,
  assessmentSmellSchema,
  recordDecisionSchema,
  requestKindSchema,
} from '../intake/assessment.js';

export const proposalCrKeySchema = z
  .string()
  .regex(/^C\d+$/)
  .describe('The proposed change request: C1, C2 … dense, in the order proposed.');

export const proposalOutcomeSchema = z.enum([
  'proceed',
  'needs_epic',
  'duplicate_of',
  'reject',
  'defer',
]);
export type ProposalOutcome = z.infer<typeof proposalOutcomeSchema>;

export const proposalVerdictSchema = z.object({
  outcome: proposalOutcomeSchema.describe(
    'proceed: the change requests below do the work.\n' +
      'needs_epic: a Request, a Bug or Tech debt that needs more than one change request — ' +
      'propose the ones it would need; the person makes it an Epic.\n' +
      'duplicate_of: the work is already asked for, by the work item or change request named.\n' +
      'reject: it should not be done; say why.\n' +
      'defer: not now; say what it waits for.',
  ),
  reason: facts(),
  duplicateOf: z
    .object({
      workItem: z.string().max(20).optional(),
      changeRequest: z
        .object({ repositoryId: z.uuid(), number: z.number().int().positive() })
        .optional(),
    })
    .optional(),
});
export type ProposalVerdict = z.infer<typeof proposalVerdictSchema>;

export const proposedChangeRequestSchema = z.object({
  key: proposalCrKeySchema,
  repositoryId: z.uuid(),
  title: z.string().min(1).max(200),
  kind: requestKindSchema.optional(),
  // The "Done when" lines it delivers.
  covers: z.array(doneWhenIdSchema),
  // The keys of the change requests it comes after: an Epic's order. Empty
  // for every other kind.
  after: z.array(proposalCrKeySchema),
  requirements: z.array(assessmentRequirementSchema).min(1),
  scope: assessmentScopeSchema,
  areas: z.array(assessmentAreaSchema).min(1),
  constraints: z.array(assessmentConstraintSchema),
  openQuestions: z.array(assessmentOpenQuestionSchema),
  smells: z.array(assessmentSmellSchema),
  // A rework only (stage 4, 9b): one of the Epic's change requests, carried into the new plan.
  // `keep`: as it is (every started one is kept); `restate`: a draft whose brief this entry
  // rewrites. Absent: a new change request.
  existing: z
    .object({ changeRequestId: z.uuid(), action: z.enum(['keep', 'restate']) })
    .optional()
    .describe(
      'A rework only: the Epic change request this entry is. keep: unchanged (every started one). restate: a draft rewritten from this entry. Leave out for a new change request.',
    ),
});
export type ProposedChangeRequest = z.infer<typeof proposedChangeRequestSchema>;

// A rework's own part (stage 4, 9b): the drafts it drops, and what changes for each started
// change request, which it never changes itself.
export const proposalReworkSchema = z.object({
  drop: z.array(z.object({ changeRequestId: z.uuid(), why: z.string().min(1).max(400) })),
  affected: z.array(z.object({ changeRequestId: z.uuid(), what: z.string().min(1).max(1000) })),
});
export type ProposalRework = z.infer<typeof proposalReworkSchema>;

// ── The Epic's plan ─────────────────────────────────────────────────────────

const componentKey = z.string().regex(/^K\d+$/);

export const epicPlanSchema = z.object({
  goals: facts(),
  nonGoals: z.array(z.string().max(300)),
  entities: z.array(
    z.object({
      key: z.string().regex(/^N\d+$/),
      name: z.string().max(80),
      meaning: z.string().max(300),
      lifecycle: z.string().max(300),
      // The component key that owns it.
      owner: componentKey,
    }),
  ),
  // Across repository lines, in domain terms.
  contracts: z.array(
    z.object({
      key: z.string().regex(/^T\d+$/),
      // Two component keys in different repositories.
      between: z.array(componentKey).length(2),
      what: z.string().max(600),
      // The change request keys on both sides that honour it.
      honouredBy: z.array(proposalCrKeySchema).min(1),
    }),
  ),
  designDecisions: z.array(
    z.object({
      key: z.string().regex(/^ED\d+$/),
      decision: z.string().max(200),
      chosen: z.string().max(300),
      alternatives: z
        .array(z.object({ option: z.string().max(200), whyNot: z.string().max(300) }))
        .min(1),
      // The change request keys it binds.
      concerns: z.array(proposalCrKeySchema),
    }),
  ),
  quality: z.object({ security: facts(), operations: facts(), cost: facts() }),
  risks: z.array(z.object({ risk: z.string().max(300), mitigation: z.string().max(300) })),
  // The rollout and migration shape.
  rollout: facts(),
  // The main components, at the Epic's altitude.
  components: z
    .array(
      z.object({
        key: componentKey,
        name: z.string().max(80),
        role: z.string().max(300),
        repositoryId: z.uuid(),
        functionalAreaId: z.string().max(64).optional(),
        change: z.enum(['new', 'changed']),
        implementedBy: z.array(proposalCrKeySchema),
        // Its runtime role, read for the card's icon in the high-level design
        // (_plans/high-level-design/plan.md, 5.1). Optional so a plan stored before it reads;
        // the gate requires it on every new Epic and Epic-rework submission.
        kind: componentKindSchema.optional(),
      }),
    )
    .min(1),
  relations: z.array(z.object({ from: componentKey, to: componentKey, what: z.string().max(200) })),
  // The implementation plan: which change requests run side by side, in order.
  waves: z
    .array(
      z.object({
        changeRequests: z.array(proposalCrKeySchema).min(1),
        why: z.string().max(300),
      }),
    )
    .min(1),
  // The one page a reviewer reads first (_plans/high-level-design/plan.md, 5.1): its views name
  // the components above by their K-keys. Optional so a plan stored before it reads; the gate
  // requires it on every new Epic and Epic-rework submission.
  highLevel: epicHighLevelDesignSchema.optional(),
});
export type EpicPlan = z.infer<typeof epicPlanSchema>;

// ── The proposal ────────────────────────────────────────────────────────────

export const proposalSchema = z.object({
  verdict: proposalVerdictSchema,
  // The work item restated, once.
  understood: facts(),
  // proceed: one, or 1..8 on an Epic; needs_epic: the ones it would need;
  // otherwise empty.
  changeRequests: z.array(proposedChangeRequestSchema).max(8),
  // Shared by every change request.
  decisions: z.array(recordDecisionSchema),
  // The kind's own notes, checked by its schema.
  notes: z.record(z.string(), z.unknown()),
  // Required on an Epic, absent otherwise.
  epicPlan: epicPlanSchema.optional(),
  // Required on a rework of an Epic's plan (stage 4, 9b), absent otherwise.
  rework: proposalReworkSchema.optional(),
  needs: z.array(assessmentRequirementSchema).min(1).optional(),
});
export type Proposal = z.infer<typeof proposalSchema>;

// What `update_proposal` takes: every field of the proposal, of each change
// request and of the plan optional — written out, as zod 4 has no deep
// partial. A draft is never gated; only `submit_proposal` is.
export const proposedChangeRequestDraftSchema = proposedChangeRequestSchema.partial().extend({
  key: proposalCrKeySchema,
});

export const epicPlanDraftSchema = epicPlanSchema.partial();

export const proposalDraftSchema = z.object({
  verdict: proposalVerdictSchema.partial().optional(),
  understood: z.array(z.string().max(600)).optional(),
  changeRequests: z.array(proposedChangeRequestDraftSchema).max(8).optional(),
  decisions: z.array(recordDecisionSchema).optional(),
  notes: z.record(z.string(), z.unknown()).optional(),
  epicPlan: epicPlanDraftSchema.optional(),
  rework: proposalReworkSchema.partial().optional(),
  needs: z.array(assessmentRequirementSchema).optional(),
});
export type ProposalDraft = z.infer<typeof proposalDraftSchema>;

// ── ask_owner ───────────────────────────────────────────────────────────────

export const intakeQuestionOptionSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(120),
  // What choosing it changes.
  detail: z.string().max(400),
  recommended: z.boolean().optional(),
  // Why it is recommended; required on the recommended option.
  reason: z.string().max(400).optional(),
});

export const questionLevelSchema = z.enum(['product', 'technical']);
export type QuestionLevelName = z.infer<typeof questionLevelSchema>;

export const intakeQuestionSchema = z.object({
  question: z.string().min(1).max(300),
  // 'product' when a product person can answer it without knowing the code; absent = technical.
  level: questionLevelSchema.optional(),
  // Why it matters.
  why: z.string().min(1).max(500),
  // What the answer changes: 'C1.R2', 'C1.scope', 'understood', 'plan.waves'.
  affects: z.array(z.string().min(1).max(60)).min(1),
  // A path and line in a pinned checkout, when the code is where it comes from.
  location: z.string().max(500).optional(),
  options: z.array(intakeQuestionOptionSchema).min(2).max(4),
});
export type IntakeQuestionInput = z.infer<typeof intakeQuestionSchema>;

export const askIntakeOwnerSchema = z.object({
  questions: z.array(intakeQuestionSchema).min(1).max(5),
});

// The person's answer to one question: an option, their own words, or the
// recommendation as it stands.
export const intakeAnswerSchema = z.union([
  z.object({ optionId: z.string().min(1).max(40) }),
  z.object({ text: z.string().min(1).max(4000) }),
  z.object({ useRecommendation: z.literal(true) }),
]);
export type IntakeAnswer = z.infer<typeof intakeAnswerSchema>;
