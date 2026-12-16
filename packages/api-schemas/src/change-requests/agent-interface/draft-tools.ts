// The change request agent interface's gated tools for merge conflicts, drafts and preview leases
// (_plans/change-request-agent-interface.md 4.5, 4.6, 4.9). Each always needs a person's approval:
// called, it answers `needs_approval` (`actToolResultSchema`) and does nothing until a person
// approves. Every input takes the agent's `reason`.

import { z } from 'zod';

import { conflictDecisionOutcomeSchema, MERGE_RESOLUTION_CAPS } from '../base-conflict.js';
import { assessmentAreaSchema } from '../intake/assessment.js';
import { actToolResultSchema } from './act-tools.js';

const changeRequestId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);

// ── Inputs ──────────────────────────────────────────────────────────────────

// 4.5 The change request's open merge conflict (`conflict_status` names it): `decide` one conflict
// in it (`itemId`, `outcome`, and `text` for `edited`), `propose` — ask Claude again after its
// proposal failed — or `merge` — write and push the merge from the decisions, then Resume.
export const resolveConflictInputSchema = z
  .object({
    changeRequestId,
    baseConflictId: z.uuid(),
    action: z.enum(['decide', 'propose', 'merge']),
    itemId: z.uuid().optional(),
    outcome: conflictDecisionOutcomeSchema.optional(),
    text: z.string().max(MERGE_RESOLUTION_CAPS.text).optional(),
    reason,
  })
  .refine((a) => a.action !== 'decide' || (a.itemId !== undefined && a.outcome !== undefined), {
    message: '`decide` needs `itemId` and `outcome`',
    path: ['itemId'],
  });

// 4.6 The request text of a draft (`PATCH /:id`): its title, requirements or assurance-level pin.
export const editDraftInputSchema = z
  .object({
    changeRequestId,
    title: z.string().min(1).max(500).optional(),
    requirements: z.string().min(1).max(100_000).optional(),
    assuranceLevelPin: z.union([z.literal(1), z.literal(2), z.literal(3), z.null()]).optional(),
    reason,
  })
  .refine(
    (b) =>
      b.title !== undefined || b.requirements !== undefined || b.assuranceLevelPin !== undefined,
    { message: 'at least one of title, requirements or assuranceLevelPin is required' },
  );

// 4.6 The change request's functional areas (`PATCH /:id/areas`), any time in its life: they
// replace the intake's classification and reach every step still to run.
export const setAreasInputSchema = z.object({
  changeRequestId,
  areas: z.array(assessmentAreaSchema).min(1).max(16),
  reason,
});

// 4.6 Delete a draft (`DELETE /:id`). Only a draft: a started change request is cancelled, not
// deleted.
export const deleteDraftInputSchema = z.object({ changeRequestId, reason });

// 4.6 Start a draft (`/:id/start`); `anyway` is Start anyway, past an overlap warning or a work
// item that waits.
export const startCrInputSchema = z.object({
  changeRequestId,
  anyway: z.boolean().default(false),
  reason,
});

// 4.9 Release the change request's preview lease (`DELETE /preview-leases/:changeRequestId`) and
// wake every change request waiting for one. Nothing checks the preview is gone: the approving
// person says so.
export const releasePreviewLeaseInputSchema = z.object({ changeRequestId, reason });

export const CR_DRAFT_TOOL_INPUTS = {
  resolve_conflict: resolveConflictInputSchema,
  edit_draft: editDraftInputSchema,
  set_areas: setAreasInputSchema,
  delete_draft: deleteDraftInputSchema,
  start_cr: startCrInputSchema,
  release_preview_lease: releasePreviewLeaseInputSchema,
} as const;

export type CrDraftToolName = keyof typeof CR_DRAFT_TOOL_INPUTS;
export type CrDraftToolInput<T extends CrDraftToolName> = z.infer<(typeof CR_DRAFT_TOOL_INPUTS)[T]>;

// ── Results ─────────────────────────────────────────────────────────────────

export const CR_DRAFT_TOOL_RESULTS = {
  resolve_conflict: actToolResultSchema,
  edit_draft: actToolResultSchema,
  set_areas: actToolResultSchema,
  delete_draft: actToolResultSchema,
  start_cr: actToolResultSchema,
  release_preview_lease: actToolResultSchema,
} as const;
