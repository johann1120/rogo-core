// `cr.merge_resolved` — a merge conflict with a change request's target branch merged by a person
// (rogo-mvp `_plans/merge-conflict-with-main.md` 4.2): who decided each conflict how, who pressed
// Merge and resume, and the merge commit. One per merge conflict; a repeat after a crash, which
// finds the merge already written and goes on from the push, says `repeated`.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const MERGE_DECISIONS_MAX = 100;

export const mergeDecisionSchema = z.object({
  // The conflict as Claude and the tool name it: c1, c2, …
  conflict: z.string().min(1),
  path: z.string().min(1),
  outcome: z.enum(['approved', 'edited', 'left', 'right']),
  // Who decided it: a person's subject.
  by: z.string().min(1),
});
export type MergeDecision = z.infer<typeof mergeDecisionSchema>;

export const crMergeResolvedPayloadSchema = z.object({
  baseConflictId: z.string().min(1),
  // `check`: the merge check before the final review or the close; `redo`: a redo's update.
  source: z.enum(['check', 'redo']),
  // The activity whose check found it.
  activityType: z.string().min(1),
  targetBranch: z.string().min(1),
  // The target's commit merged in, the change request's head it was merged into (the merge's
  // first parent), the merge.
  targetSha: z.string().min(1),
  oursSha: z.string().min(1),
  mergeSha: z.string().min(1),
  // Who pressed Merge and resume.
  by: z.string().min(1),
  repeated: z.boolean(),
  decisions: z.array(mergeDecisionSchema).max(MERGE_DECISIONS_MAX),
  decisionsTotal: z.number().int().nonnegative(),
  // Uncommitted changes in the worktree to files the merge wrote, replaced by its version.
  setAside: z.array(z.string().min(1)).max(50).optional(),
  truncated: z.boolean().optional(),
});
export type CrMergeResolvedPayload = z.infer<typeof crMergeResolvedPayloadSchema>;

export const crMergeResolvedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.merge_resolved'),
  payload: crMergeResolvedPayloadSchema,
});
export type CrMergeResolvedEvent = z.infer<typeof crMergeResolvedSchema>;
