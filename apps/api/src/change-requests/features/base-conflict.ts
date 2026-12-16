// The merge conflict tool's routes (_plans/merge-conflict-with-main.md 4.1), mounted under
// `/api/change-requests/:id/base-conflict` by `change-requests.routes.ts`:
//
//   GET  /                              the open merge conflict whole; 404 when there is none
//   POST /items/:itemId/decision        a person's decision on one conflict
//   POST /propose                       Claude asked again, after its proposal failed
//   POST /merge                         the merge written and pushed, then Resume (202)
//
// Every body names the merge conflict the page shows, and one that is no longer the CR's open
// one is refused 409 BASE_CONFLICT_CHANGED. The guard is the control routes' (Open decision I):
// whoever may Resume the CR may decide and merge. The rules are the core's
// (`core/pipeline/base-conflict`); this maps them to HTTP.

import type { BaseConflictRef, DecideConflictBody } from '@rogo/api-schemas';
import { isTerminalCrStatus } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { NextFunction, Request, Response } from 'express';
import { getLogger } from '../../logger.js';
import { actorOf } from '../../platform/features/middleware/actor.js';
import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import { actorId, type RecordedActor } from '../../shared/core/domain/actor.js';
import { CrNotControllableError } from '../../shared/core/domain/errors.js';
import { HttpError, notFound } from '../../shared/features/_shared/httpErrors.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import {
  applyMergeResolution,
  decideConflict,
  proposeAgain,
  readBaseConflictView,
} from '../core/pipeline/base-conflict/index.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';

import { assertWorkflowCanAct, sendControlSignal } from './control.js';
import { toHttpError } from './errors.js';

async function viewOrNotFound(id: string) {
  const view = await readBaseConflictView(id);
  if (view === undefined) throw notFound('ChangeRequest', id);
  if (view === null) {
    throw new HttpError(404, 'NOT_FOUND', 'This change request has no open merge conflict.');
  }
  return view;
}

export async function getBaseConflictHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params as { id: string };
    res.json({ data: await viewOrNotFound(id) });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function decideConflictHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const body = req.body as DecideConflictBody;
    const decided = await decideConflict({
      changeRequestId: id,
      baseConflictId: body.baseConflictId,
      itemId,
      outcome: body.outcome,
      text: body.text ?? null,
      by: actorId(actorOf(req)),
    });
    if (decided === null) throw notFound('ChangeRequest', id);
    res.json({ data: await viewOrNotFound(id) });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function proposeAgainHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params as { id: string };
    const { baseConflictId } = req.body as BaseConflictRef;
    if (!(await proposeAgain(id, baseConflictId))) throw notFound('ChangeRequest', id);
    res.json({ data: await viewOrNotFound(id) });
  } catch (error) {
    next(toHttpError(error));
  }
}

// The merge, then Resume. The merge is written before the workflow hears of it; a Resume
// refused leaves it standing — the merge conflict is resolved, so the CR page shows its ordinary
// banner and its own Resume — and the answer says so.
export async function mergeBaseConflictHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = req.params as { id: string };
    const { baseConflictId } = req.body as BaseConflictRef;
    const merged = await mergeBaseConflict(id, { baseConflictId, by: actorOf(req) });
    res.status(202).json({ data: merged });
  } catch (error) {
    next(toHttpError(error));
  }
}

export interface BaseConflictMerge {
  mergeSha: string;
  resumed: boolean;
  resumeError: string | null;
}

// The merge itself, for the route and the agent interface's `resolve_conflict`
// (_plans/change-request-agent-interface.md 4.5). `audit` is the act's context, carried onto the
// Resume's `cr.control_requested` line. Throws 404 (no change request), `CrNotControllableError`
// (a draft or an ended one), the workflow-cannot-act refusal, and the core's merge refusals
// (`BaseConflictChangedError`, `UndecidedConflictsError`, …) for `toHttpError`.
export async function mergeBaseConflict(
  id: string,
  options: { baseConflictId: string; by: RecordedActor; audit?: ActionAuditContext },
): Promise<BaseConflictMerge> {
  const { baseConflictId, audit } = options;
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  if (cr.status === 'draft') throw new CrNotControllableError(id, 'not-started');
  if (isTerminalCrStatus(cr.status)) throw new CrNotControllableError(id, cr.status);
  // A workflow that cannot replay would accept the Resume and never run it: refuse before git.
  await assertWorkflowCanAct(id, workflowIdFor(id));
  const by = actorId(options.by);
  const applied = await applyMergeResolution({ changeRequestId: id, baseConflictId, by });
  if (applied === null) throw notFound('ChangeRequest', id);
  let resumeError: string | null = null;
  try {
    await sendControlSignal(id, 'resume', by, audit);
  } catch (error) {
    resumeError = errorMessage(error);
    getLogger().warn(
      { changeRequestId: id, baseConflictId, mergeSha: applied.mergeSha, err: error },
      'base_conflict.merge.resume_failed',
    );
  }
  getLogger().info(
    {
      changeRequestId: id,
      baseConflictId,
      mergeSha: applied.mergeSha,
      repeated: applied.repeated,
      by,
    },
    'base_conflict.merged',
  );
  return { mergeSha: applied.mergeSha, resumed: resumeError === null, resumeError };
}
