import { z } from 'zod';

import { activityStageSchema } from '../change-requests/activity.js';

export const scopeLevelSchema = z.enum([
  'global',
  'client',
  'customer',
  'repository',
  'change_request',
]);
export type ScopeLevel = z.infer<typeof scopeLevelSchema>;

// The assurance level an assignment row is keyed on; null = every level
// (five-signal-design-triage Phase 3). Mirrors `AssignmentLevel` in the api's
// `core/domain/types.ts` and the level the design triage hoists.
//
// It was keyed on the triage's `depth` word, which answered four unrelated
// questions at once. The level answers exactly this one — it is the max over
// what the change MOVES (a contract, a one-way door) and WHERE it lands.
export const assignmentLevelSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type AssignmentLevel = z.infer<typeof assignmentLevelSchema>;

// Who wrote the row (admin-ui-execution-and-defaults Phase 0/7): an
// operator's own edit, or the solution architect's implementation-profile
// pick written on approval. Default 'operator'.
export const assignmentSourceSchema = z.enum(['operator', 'architect']);
export type AssignmentSource = z.infer<typeof assignmentSourceSchema>;

export const activityAgentSchema = z.object({
  id: z.uuid(),
  activityType: z.string(),
  agentId: z.uuid().nullable(),
  scopeLevel: scopeLevelSchema,
  scopeId: z.uuid().nullable(),
  assuranceLevel: assignmentLevelSchema.nullable(),
  source: assignmentSourceSchema,
  clientId: z.uuid().nullable(),
  customerId: z.uuid().nullable(),
  repositoryId: z.uuid().nullable(),
  changeRequestId: z.uuid().nullable(),
  // A review panel's members, in order (_plans/review-panels.md, 2.2). Empty:
  // the row is one agent, `agentId`. Two or more: a panel, and `agentId` is its
  // consolidator.
  panelMemberIds: z.array(z.uuid()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ActivityAgent = z.infer<typeof activityAgentSchema>;

// Body refines: global ⇒ scopeId must be null. Otherwise scopeId required.
export const upsertActivityAssignmentBodySchema = z
  .object({
    activityType: z.string().min(1).max(100),
    agentId: z.uuid().nullable(),
    scopeLevel: scopeLevelSchema,
    scopeId: z.uuid().nullable(),
    // Part of the row's identity (Phase 3): absent and null both mean the
    // every-level row; 1 / 2 / 3 address the level-keyed row.
    assuranceLevel: assignmentLevelSchema.nullable().optional(),
    // Absent = 'operator' — every writer except the Phase 7 on-approval hook.
    source: assignmentSourceSchema.optional(),
    // The row's review-panel members, in order (_plans/review-panels.md, 2.4):
    // with members `agentId` is the consolidator. Absent or [] = one agent.
    panelMemberIds: z.array(z.uuid()).optional(),
  })
  .refine(
    (data) =>
      (data.scopeLevel === 'global' && data.scopeId === null) ||
      (data.scopeLevel !== 'global' && data.scopeId !== null),
    {
      message: 'scopeId must be null for global scope, and required otherwise',
      path: ['scopeId'],
    },
  );
export type UpsertActivityAssignmentBody = z.infer<typeof upsertActivityAssignmentBodySchema>;

export const resolveAssignmentParamsSchema = z.object({
  repositoryId: z.uuid(),
  activityType: z.string().min(1).max(100),
});
export type ResolveAssignmentParams = z.infer<typeof resolveAssignmentParamsSchema>;

export const resolveAssignmentQuerySchema = z.object({
  changeRequestId: z.uuid().optional(),
});
export type ResolveAssignmentQuery = z.infer<typeof resolveAssignmentQuerySchema>;

// Who runs it — the resolved agent for ONE assignment. IDs only: the web
// already has the agents list fetched for its picker (each agent carries its
// own harness/model/mode/effort now, admin-ui-execution-and-defaults Phase
// 10), and joins against that rather than carrying a second schema.
export const effectiveAssignmentSchema = z.object({
  // The winning row's own id — "Clear this override" (Phase 2's StepEditor)
  // deletes by id, and only ever shows when `from === scope`, so this is the
  // one extra field IDs-only still needs to carry.
  id: z.uuid(),
  // null = the row explicitly skips (no agent), or names an agent that no
  // longer exists — NOT the same as `effective` itself being null. `id` and
  // `from` still say which row is in force and where, so "Clear this
  // override" keeps working on a step an operator skipped.
  agentId: z.uuid().nullable(),
  from: scopeLevelSchema,
  // The row's review-panel members, in order (_plans/review-panels.md, 2.2):
  // empty for a single agent, and whenever `agentId` is null. With members,
  // `agentId` is the consolidator.
  panelMemberIds: z.array(z.uuid()),
});
export type EffectiveAssignment = z.infer<typeof effectiveAssignmentSchema>;

export const resolvedAssignmentSchema = z.object({
  assignment: activityAgentSchema,
  resolvedFrom: scopeLevelSchema,
  // null only when no row exists anywhere in the scope chain. A row that
  // exists but explicitly skips (or names a deleted agent) is still
  // non-null — its `id`/`from` are what "Clear this override" needs.
  effective: effectiveAssignmentSchema.nullable(),
});
export type ResolvedAssignment = z.infer<typeof resolvedAssignmentSchema>;

// GET /api/activity-assignments/effective?scopeLevel=&scopeId= — one row per
// LIVE activity type, "what is in force at this scope" for every step at
// once (admin-ui-execution-and-defaults Phase 0). `scopeId` is required for
// every level except `global`.
export const effectiveAssignmentsQuerySchema = z
  .object({
    scopeLevel: scopeLevelSchema,
    scopeId: z.uuid().optional(),
  })
  .refine((data) => (data.scopeLevel === 'global') === (data.scopeId === undefined), {
    message: 'scopeId is required for every scope level except global',
    path: ['scopeId'],
  });
export type EffectiveAssignmentsQuery = z.infer<typeof effectiveAssignmentsQuerySchema>;

// What is in force AT one assurance level, for the levels whose winner is a
// DIFFERENT row from the every-level one. A step keyed nowhere carries an
// empty list — most of them do.
export const levelledAssignmentSchema = z.object({
  level: assignmentLevelSchema,
  effective: effectiveAssignmentSchema.nullable(),
});
export type LevelledAssignment = z.infer<typeof levelledAssignmentSchema>;

export const effectiveAssignmentRowSchema = z.object({
  activityType: z.string(),
  stage: activityStageSchema,
  effective: effectiveAssignmentSchema.nullable(),
  levels: z.array(levelledAssignmentSchema),
  // The scope levels consulted for this request, most specific first, always
  // ending in 'global' — the same for every row in one response.
  chain: z.array(scopeLevelSchema),
  // The level the CR's triage resolved, when the scope IS a change request
  // and the triage has run — null everywhere else. Same for every row.
  // Non-null and `levels` is empty: there is one answer, and `effective` is
  // it.
  toldAssuranceLevel: assignmentLevelSchema.nullable(),
});
export type EffectiveAssignmentRow = z.infer<typeof effectiveAssignmentRowSchema>;
