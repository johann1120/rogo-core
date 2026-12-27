// `GET /change-requests/:id/changes` and `/changes/file` — what a phase
// changed, served from the store for a committed phase and from the worktree
// for the running one (activity-cards-rework Phase 3).

import { z } from 'zod';

export const changesQuerySchema = z
  .object({
    // Omitted: every phase's stored rows merged, plus the running phase.
    phaseId: z.uuid().optional(),
    reviewRecordId: z.uuid().optional(),
  })
  .refine((query) => query.reviewRecordId === undefined || query.phaseId !== undefined, {
    path: ['phaseId'],
    message: 'The files a review changed are read within its phase',
  });
export type ChangesQuery = z.infer<typeof changesQuerySchema>;

export const changeFileQuerySchema = z.object({
  phaseId: z.uuid(),
  path: z.string().min(1).max(500),
  reviewRecordId: z.uuid().optional(),
});
export type ChangeFileQuery = z.infer<typeof changeFileQuerySchema>;

export const changedFileWireSchema = z.object({
  path: z.string(),
  // git's own letter; a rename carries its new path.
  op: z.enum(['A', 'M', 'D', 'R']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  // `_rogo/` (and legacy `_adf/`) bookkeeping — counted and folded by every
  // reader, never listed with the code.
  pipeline: z.boolean(),
});
export type ChangedFileWire = z.infer<typeof changedFileWireSchema>;

export const phaseChangesResponseSchema = z.object({
  data: z.object({
    // The exact range: a committed phase's `parent..sha`; the running phase's
    // branch head with `to: null` (the working tree); nulls for a phase that
    // has not started.
    from: z.string().nullable(),
    to: z.string().nullable(),
    files: z.array(changedFileWireSchema),
  }),
});
export type PhaseChangesResponse = z.infer<typeof phaseChangesResponseSchema>;

export const fileDiffResponseSchema = z.object({
  data: z.object({
    diff: z.string(),
    truncated: z.boolean(),
  }),
});
export type FileDiffResponse = z.infer<typeof fileDiffResponseSchema>;
