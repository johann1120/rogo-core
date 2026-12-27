// The routes of what a phase changed (activity-cards-rework Phase 3); the reads are
// `core/scope/phase-changes-read.ts` (model-step-tools 5.9).
//
// A COMMITTED phase is served from `phase_changes` — the exact `parent..sha`
// range the phase committer captured while the worktree still existed. No
// previous-phase heuristic, no merge-base: the row IS the range. The RUNNING
// phase is the one case read from the worktree: `from` is the branch head,
// `to` is null (the working tree, untracked files included). A phase that has
// not started is an empty list. The worktree is deleted when the CR closes
// and closed CRs are the ones people read most — so nothing here depends on
// it beyond the running phase.

import type { ChangesQuery } from '@rogo/api-schemas';
import type { Request, Response } from 'express';

import { assertSafePath, changeFileOf, changesOf } from '../core/scope/phase-changes-read.js';

// GET /:id/changes?phaseId=&reviewRecordId=
export async function getChangesHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const { phaseId, reviewRecordId } = req.query as ChangesQuery;
  res.json({ data: await changesOf(id, phaseId, reviewRecordId) });
}

// GET /:id/changes/file?phaseId=&path=&reviewRecordId=
export async function getChangeFileHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const {
    phaseId,
    path: relPath,
    reviewRecordId,
  } = req.query as { phaseId?: string; path?: unknown; reviewRecordId?: string };
  // Checked here too, so a missing `path` is a 400 before it is ever a string.
  assertSafePath(relPath);
  res.json({
    data: await changeFileOf(id, {
      ...(phaseId !== undefined && { phaseId }),
      ...(reviewRecordId !== undefined && { reviewRecordId }),
      path: relPath,
    }),
  });
}
