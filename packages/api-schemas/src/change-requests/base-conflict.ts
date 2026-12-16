// A merge conflict with a change request's target branch (_plans/merge-conflict-with-main.md):
// what crosses the wire. The payload Claude submits through `submit_merge_resolution` — one
// resolution per conflict, each with why (Phase 2); the summary a merge-conflict park carries on
// the CR's problem (Phase 3); the tool's view, the request bodies and the merge's answer
// (Phase 4).
//
// Left is the target branch, right is this change request.

import { z } from 'zod';

import { facts } from '../shared/common.js';

// The caps the submit gate holds a resolution to. `text` is a merged region — both sides of a
// conflict may be up to 20 000 characters, so their merge up to twice that.
export const MERGE_RESOLUTION_CAPS = { conflicts: 100, text: 40_000, why: 2000 } as const;

export const mergeResolutionChoiceSchema = z.enum(['left', 'right', 'merged']);
export type MergeResolutionChoice = z.infer<typeof mergeResolutionChoiceSchema>;

export const conflictResolutionSchema = z.object({
  conflictId: z
    .string()
    .min(1)
    .max(16)
    .describe('The conflict, by the id the first message gives it (c1, c2, …).'),
  choice: mergeResolutionChoiceSchema.describe(
    "left: the target branch's side as it is. right: this change request's side as it is. " +
      'merged: your own text, keeping what both sides meant. A whole-file conflict takes left or right only.',
  ),
  text: z
    .string()
    .max(MERGE_RESOLUTION_CAPS.text)
    .nullable()
    .optional()
    .describe(
      'For merged only: the lines that replace the conflict, exactly as the file should read there, ' +
        'with no conflict markers. Leave it out for left or right.',
    ),
  why: facts({
    total: MERGE_RESOLUTION_CAPS.why,
    describe:
      'Why this resolution, one fact per entry: what each side changed there, and why the result ' +
      'keeps what it keeps.',
  }),
});
export type ConflictResolution = z.infer<typeof conflictResolutionSchema>;

export const submitMergeResolutionSchema = z.object({
  resolutions: z
    .array(conflictResolutionSchema)
    .min(1)
    .max(MERGE_RESOLUTION_CAPS.conflicts)
    .describe('One resolution per conflict: every conflict the first message lists, once.'),
});
export type SubmitMergeResolution = z.infer<typeof submitMergeResolutionSchema>;

// ── The summary on a merge-conflict park (Phase 3) ──────────────────────────

const baseConflictSourceSchema = z.enum(['check', 'redo']);

const baseConflictProposalStateSchema = z.enum(['queued', 'running', 'proposed', 'failed']);

// What the CR page says about the merge conflict its park is: the CR snapshot's
// `problem.conflict`, set only for the park the merge conflict belongs to.
export const baseConflictSummarySchema = z.object({
  id: z.string(),
  // `check`: the merge check before the final review or the close; `redo`: a redo's update
  // from the target branch.
  source: baseConflictSourceSchema,
  // The activity whose check found it.
  activityType: z.string(),
  targetBranch: z.string(),
  // Left: the target branch's sha the check merged.
  targetSha: z.string(),
  // Right: the change request's head it merged into.
  oursSha: z.string(),
  // The target's commits not in the change request, newest first, at most 50; the total is
  // always whole.
  commits: z.array(z.object({ sha: z.string(), subject: z.string() })),
  commitsTotal: z.number().int().nonnegative(),
  // Each file the merge conflicts in, with how many conflicts it holds, in the merge's order.
  files: z.array(z.object({ path: z.string(), conflicts: z.number().int().nonnegative() })),
  // Every conflict, and how many Claude proposed and a person decided.
  conflicts: z.number().int().nonnegative(),
  proposed: z.number().int().nonnegative(),
  decided: z.number().int().nonnegative(),
  // Where Claude's proposal stands, and why it failed when it did.
  proposalState: baseConflictProposalStateSchema,
  proposalError: z.string().nullable(),
});
export type BaseConflictSummary = z.infer<typeof baseConflictSummarySchema>;

// ── The tool: the merge conflict whole, the decisions, the merge (Phase 4) ──

const fileConflictWhySchema = z.enum([
  'deleted_left',
  'deleted_right',
  'added_both',
  'binary',
  'rename',
  'too_large',
  'other',
]);
export type FileConflictWhyWire = z.infer<typeof fileConflictWhySchema>;

// How a person decided one conflict: Claude's proposal as it is, their own text, or one side.
export const conflictDecisionOutcomeSchema = z.enum(['approved', 'edited', 'left', 'right']);
export type ConflictDecisionOutcome = z.infer<typeof conflictDecisionOutcomeSchema>;

// One conflict as the tool shows it: a conflicted region of a text file (`text`), or a whole
// file a person takes one side of (`file`, with `why`). A side null: that side has no such
// file, or its text is not kept (binary, too large).
export const baseConflictItemViewSchema = z.object({
  id: z.string(),
  // The id Claude and the assistant know it by: c1, c2, …
  key: z.string(),
  path: z.string(),
  ordinal: z.number().int().nonnegative(),
  kind: z.enum(['text', 'file']),
  why: fileConflictWhySchema.nullable(),
  // A rename's path on each side, when it is not `path`.
  leftPath: z.string().nullable(),
  rightPath: z.string().nullable(),
  left: z.string().nullable(),
  right: z.string().nullable(),
  base: z.string().nullable(),
  contextBefore: z.string(),
  contextAfter: z.string(),
  // Where a text conflict begins in the merged file; null for a file-level one.
  startLine: z.number().int().positive().nullable(),
  proposal: z
    .object({
      choice: mergeResolutionChoiceSchema,
      text: z.string().nullable(),
      why: z.array(z.string()),
    })
    .nullable(),
  decision: z
    .object({
      outcome: conflictDecisionOutcomeSchema,
      text: z.string().nullable(),
      by: z.string(),
      at: z.string(),
    })
    .nullable(),
});
export type BaseConflictItemView = z.infer<typeof baseConflictItemViewSchema>;

// `GET /:id/base-conflict`: the change request's open merge conflict, every conflict in it,
// whether the CR is parked on it now (Merge and resume needs that), and the customer it
// belongs to (the assistant's conversation is that customer's).
export const baseConflictViewSchema = baseConflictSummarySchema.extend({
  redoRequestId: z.string().nullable(),
  parked: z.boolean(),
  customerId: z.string().nullable(),
  items: z.array(baseConflictItemViewSchema),
});
export type BaseConflictView = z.infer<typeof baseConflictViewSchema>;

export const baseConflictItemParamSchema = z.object({
  id: z.uuid(),
  itemId: z.uuid(),
});
export type BaseConflictItemParam = z.infer<typeof baseConflictItemParamSchema>;

// Every body names the merge conflict the page shows: one that is no longer the CR's open
// merge conflict is refused (409 BASE_CONFLICT_CHANGED).
export const baseConflictRefSchema = z.object({ baseConflictId: z.uuid() });
export type BaseConflictRef = z.infer<typeof baseConflictRefSchema>;

// A person's decision on one conflict. `text` is theirs for `edited` (what they approve) and
// ignored otherwise; a whole-file conflict takes `left` or `right` only.
export const decideConflictBodySchema = baseConflictRefSchema.extend({
  outcome: conflictDecisionOutcomeSchema,
  text: z.string().max(MERGE_RESOLUTION_CAPS.text).optional(),
});
export type DecideConflictBody = z.infer<typeof decideConflictBodySchema>;

// `POST /:id/base-conflict/merge`'s answer: the merge written and pushed, and whether the
// parked step was resumed. A Resume refused leaves the merge standing; the CR page then offers
// its own Resume.
export const baseConflictMergedSchema = z.object({
  mergeSha: z.string(),
  resumed: z.boolean(),
  resumeError: z.string().nullable(),
});
export type BaseConflictMerged = z.infer<typeof baseConflictMergedSchema>;
