import {
  baseConflictItemParamSchema,
  baseConflictRefSchema,
  type ChangeRequestListQuery,
  changeFileQuerySchema,
  changeRequestListQuerySchema,
  changesQuerySchema,
  crEventsQuerySchema,
  decideConflictBodySchema,
  type GrantGateBudgetBody,
  grantGateBudgetBodySchema,
  idParamSchema,
  type OverrideReviewBody,
  overrideReviewBodySchema,
  type RedoBody,
  type RedoPreviewQuery,
  redoBodySchema,
  redoPreviewQuerySchema,
  resolveTicketBodySchema,
  type SkipStepBody,
  skipStepBodySchema,
  ticketIdParamSchema,
  updateChangeRequestBodySchema,
  updateCrAreasBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import {
  cancelSessionHandler,
  startSessionHandler,
  submitSessionHandler,
} from '../../agent-execution/features/interactive-tickets/interactive-sessions.routes.js';
import {
  listOpenTicketsHandler,
  openVscodeWorkspaceHandler,
  resolveTicketHandler,
} from '../../agent-execution/features/interactive-tickets/interactive-tickets.routes.js';
import {
  getSessionEventsHandler,
  getSessionSnapshotHandler,
} from '../../agent-execution/features/interactive-tickets/session-snapshot.js';
import { getOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { viewerOf } from '../../platform/features/middleware/viewer.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { HttpError, notFound } from '../../shared/features/_shared/httpErrors.js';
import {
  serialiseChangeRequest,
  serialiseListedChangeRequest,
  serialisePage,
} from '../../shared/features/_shared/serialise.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import { SkipRefusedError } from '../core/pipeline/owed-steps/owed-steps.js';
import { CrProjectionUnavailableError, unreadableOf } from '../core/pipeline/read-cr-state-view.js';
import { releaseChangeRequest } from '../core/pipeline/release-change-request.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { type CrStateProjection, getCrStateReader } from '../core/ports/CrStateReader.port.js';
import { reconcileChangeRequest } from '../core/reconcile/index.js';
import { statusOf } from '../core/state/status.js';
import { findStepInService, StepInRefusedError } from '../core/step-in/StepInService.js';
import {
  decideConflictHandler,
  getBaseConflictHandler,
  mergeBaseConflictHandler,
  proposeAgainHandler,
} from './base-conflict.js';
import { getChangeFileHandler, getChangesHandler } from './changes.js';
import {
  grantGateBudget,
  redoFromStep,
  redoPreview,
  redoRequestsOf,
  sendControlSignal,
  workflowStatus,
} from './control.js';
import { updateCrAreasHandler } from './cr-areas.routes.js';
import { deleteChangeRequest, restartCr, startCr, updateDraftDetails } from './cr-lifecycle.js';
import {
  designReviewVerdictSchema,
  getDesignReviewStateHandler,
  submitDesignReviewVerdictHandler,
} from './design-review/design-review.routes.js';
import { pauseHeldRelease } from './dispatcher-control.js';
import { toHttpError } from './errors.js';
import { overrideReview } from './override-review.js';
import { redoStepsOf } from './redo-steps.js';
import { skipStep } from './skip-step.js';
import {
  getEventsHandler,
  getFileHandler,
  getReviewEvidenceHandler,
  getSnapshotHandler,
  getStepFilesHandler,
} from './snapshot.js';

export const changeRequestsRouter: ExpressRouter = Router();

// `customerId` narrows the page to the CRs of that customer's repositories,
// `productId` to those of that product of it.
changeRequestsRouter.get(
  '/',
  validate({ query: changeRequestListQuerySchema }),
  async (req, res) => {
    const { cursor, limit, customerId, productId } = req.query as ChangeRequestListQuery;
    // Every repository the customer (or the product) owns, deactivated ones
    // too: their CRs are still its. A product not the customer's owns none.
    const places = viewerOf(res).restrictedTo('cr.view');
    const repositoryIds =
      customerId === undefined && !places
        ? undefined
        : await getOrgDirectory().repositoryIdsOf(customerId, productId, places);
    const page = await getChangeRequestService().list({
      ...(cursor !== undefined && { cursor }),
      ...(limit !== undefined && { limit }),
      ...(repositoryIds !== undefined && { repositoryIds }),
    });
    const checkpoints = await getCrStateReader().readMany(page.data.map((cr) => cr.id));
    const projections = new Map(
      checkpoints.map((projection) => [projection.state.crId, projection]),
    );
    // A row without a projection is named under `unreadable`, never failing the page.
    const missing = page.data.filter((cr) => !projections.has(cr.id)).map((cr) => cr.id);
    const stranded =
      missing.length === 0 ? [] : await getChangeRequestService().findSummaries(missing);
    const unreadable = stranded.map((cr) => unreadableOf(cr));
    const listed = { ...page, data: page.data.filter((cr) => projections.has(cr.id)) };
    res.json({
      ...serialisePage(listed, (cr) =>
        projectedRow(serialiseListedChangeRequest(cr), projections.get(cr.id)),
      ),
      unreadable,
    });
  },
);

// Metadata comes from its row; current workflow facts and their read identity come from
// one durable checkpoint, including while no worker can answer.
function projectedRow<T extends { id: string }>(
  row: T,
  projection: CrStateProjection | null | undefined,
) {
  if (projection === null || projection === undefined)
    throw new CrProjectionUnavailableError(row.id);
  const { state } = projection;
  return {
    ...row,
    status: statusOf(state),
    prUrl: state.delivery.pr?.url ?? null,
    phasesTotal: state.phases.length,
    phasesCompleted: state.phases.filter((phase) => phase.status === 'completed').length,
    projection: {
      generation: projection.generation,
      seq: projection.seq,
      updatedAt: projection.updatedAt,
    },
  };
}

// No `POST /`: a CR is made only from a work item's intake, through
// `ChangeRequestGateway` (stage 2, chunk 4f — New request is the one way in).
// Tests, `cr:drive` and the harnesses make theirs at `/api/dev/change-requests`.

changeRequestsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const projection = await getCrStateReader().read(id);
  res.json({ data: projectedRow(serialiseChangeRequest(cr), projection) });
});

// The request text stays editable while the CR is a draft. Once it starts,
// its intake documents are what every step reads and the text freezes.
changeRequestsRouter.patch(
  '/:id',
  validate({ params: idParamSchema, body: updateChangeRequestBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const patch = req.body as {
      title?: string;
      requirements?: string;
      assuranceLevelPin?: 1 | 2 | 3 | null;
    };
    const updated = await updateDraftDetails(id, patch, actorOf(req));
    res.json({ data: serialiseChangeRequest(updated) });
  },
);

// The operator's correction to the classification the analyst made. Unlike
// the request text it stays editable for the life of the CR: a misfiled area
// is worth fixing late, and the fix reaches every step still to run.
changeRequestsRouter.patch(
  '/:id/areas',
  validate({ params: idParamSchema, body: updateCrAreasBodySchema }),
  updateCrAreasHandler,
);

// Phase 6 — read-model endpoint for the CR detail page's first paint.
changeRequestsRouter.get(
  '/:id/snapshot',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      await getSnapshotHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Git-derived done-ness — the committed files of one step folder.
changeRequestsRouter.get(
  '/:id/step-files',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      await getStepFilesHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.get(
  '/:id/attempts/:recordId/review-evidence',
  validate({ params: idParamSchema.extend({ recordId: z.uuid() }) }),
  async (req, res, next) => {
    try {
      await getReviewEvidenceHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// activity-cards-rework Phase 3 — what a phase changed: the store for a
// committed phase, the worktree for the running one.
changeRequestsRouter.get(
  '/:id/changes',
  validate({ params: idParamSchema, query: changesQuerySchema }),
  async (req, res, next) => {
    try {
      await getChangesHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.get(
  '/:id/changes/file',
  validate({ params: idParamSchema, query: changeFileQuerySchema }),
  async (req, res, next) => {
    try {
      await getChangeFileHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 6 — content of a produced document in the worktree, for the Output
// tab; the store once the worktree is gone (activity-cards-rework Phase 3).
changeRequestsRouter.get(
  '/:id/file',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      await getFileHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 6 — reconnection replay: returns events newer than `since` from
// event_log so a reconnecting Socket.io client can backfill the gap.
changeRequestsRouter.get(
  '/:id/events',
  validate({ params: idParamSchema, query: crEventsQuerySchema }),
  async (req, res, next) => {
    try {
      await getEventsHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 9 — open human-loop tickets for the CR (powers the Waiting-for-human
// panel) + the resolve surface (persist outcome, then signal resume).
changeRequestsRouter.get(
  '/:id/tickets/open',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      await listOpenTicketsHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Git-derived done-ness — manual rescan: fast-forward the CR worktree from
// origin and re-evaluate every pending step from what is committed. The same
// pass the timer runs; here on demand.
changeRequestsRouter.post(
  '/:id/reconcile',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const cr = await getChangeRequestService().findById(id);
      if (!cr) throw notFound('ChangeRequest', id);
      const result = await reconcileChangeRequest(id, { sync: true });
      res.json({ data: result });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// VS Code remote sessions — provision the viewer's own worktree for this CR
// and return the deep link that opens it. POST because it creates a worktree;
// the snapshot's `vscodeDeepLink` only says whether the button should render.
changeRequestsRouter.post(
  '/:id/tickets/:ticketId/vscode-workspace',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await openVscodeWorkspaceHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.post(
  '/:id/tickets/:ticketId/resolve',
  validate({ params: ticketIdParamSchema, body: resolveTicketBodySchema }),
  async (req, res, next) => {
    try {
      await resolveTicketHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 3 (interactive SDK session) — start / submit / cancel a steerable agent
// session for a pending interactive ticket. The orchestrator (IAgentSessionService)
// owns the lifecycle; these handlers map its typed errors to HTTP statuses
// mirroring the resolve route.
changeRequestsRouter.post(
  '/:id/tickets/:ticketId/session',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await startSessionHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.post(
  '/:id/tickets/:ticketId/session/submit',
  validate({ params: ticketIdParamSchema, body: resolveTicketBodySchema }),
  async (req, res, next) => {
    try {
      await submitSessionHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.post(
  '/:id/tickets/:ticketId/session/cancel',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await cancelSessionHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Design review (web-review-surface §3) — the reviewer's read model (redline
// over the rendered documents, alternatives, traceability, must-answer
// questions) and the two-beat verdict write.
changeRequestsRouter.get(
  '/:id/tickets/:ticketId/design-review/state',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await getDesignReviewStateHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.post(
  '/:id/tickets/:ticketId/design-review/verdict',
  validate({ params: ticketIdParamSchema, body: designReviewVerdictSchema }),
  async (req, res, next) => {
    try {
      await submitDesignReviewVerdictHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 2 (B4) — interactive-session read model (parity with the CR snapshot/
// events endpoints): a pullable view of the session's folded state + buffered
// events, so an AI can ask "what happened in this session" without a live
// socket. Read-only; behind the standard /api auth (E1 adds gating/redaction).
changeRequestsRouter.get(
  '/:id/tickets/:ticketId/session/snapshot',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await getSessionSnapshotHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.get(
  '/:id/tickets/:ticketId/session/events',
  validate({ params: ticketIdParamSchema }),
  async (req, res, next) => {
    try {
      await getSessionEventsHandler(req, res);
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  await deleteChangeRequest(id, actorOf(req));
  res.status(204).send();
});

// Starts the CR (`startChangeRequest`, the one way a CR starts): its branch
// is cut and its intake documents committed if it is a draft with none, its
// definition frozen, its workflow started. Returns the durable workflowId +
// freshly-minted correlationId so callers can correlate the rest of the run.
//
// A draft with a work item goes through the chain (stage 4, 7a: `startLinked`,
// refused while it waits; `{ anyway: true }` is Start anyway), so no path skips
// it; one with none (`/dev/change-requests`, seeds) starts with nothing carried.
// Either way the start admission holds it beside overlapping started work
// (_plans/functional-areas/functional-area-hierarchy.md, 5.3): 409
// `OVERLAP_HELD` with the Dispatcher switched on, `OVERLAP_WARNING` with it off,
// which `{ anyway: true }` starts anyway.
// No body, or `{ anyway: true }` for Start anyway.
const startBodySchema = z
  .object({ anyway: z.boolean().default(false) })
  .optional()
  .transform((body) => body ?? { anyway: false });

changeRequestsRouter.post(
  '/:id/start',
  validate({ params: idParamSchema, body: startBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const { anyway } = req.body as z.infer<typeof startBodySchema>;
      const { workflowId, correlationId } = await startCr(
        id,
        { by: actorOf(req), anyway },
        viewerOf(res),
      );
      res.status(202).json({ workflowId, correlationId });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Restart = Redo from the first step (`restartCr`): any started, non-completed CR again from its
// first step in its next generation's run, its open run terminated, its intake kept; one stranded
// on an older workflow version (no state record) back to a draft and started again. Body: optional
// `{ expectedRunId }`, the run the page showed (absent: the current run). 202 as a start; 409
// `RESTART_REFUSED` with why, or a stranded one's start's own refusal (then it is a draft).
const restartBodySchema = z
  .object({ expectedRunId: z.string().min(1).optional() })
  .optional()
  .transform((body) => body ?? {});

changeRequestsRouter.post(
  '/:id/restart',
  validate({ params: idParamSchema, body: restartBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const { expectedRunId } = req.body as z.infer<typeof restartBodySchema>;
      res.status(202).json(
        await restartCr(id, actorOf(req), viewerOf(res), {
          ...(expectedRunId !== undefined && { expectedRunId }),
        }),
      );
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The release from the stop point into implementation (_plans/mvp-rework/10-cr-orchestration.md):
// whoever may start the change request may release it, and a person's release is a command —
// overlapping work never refuses it. It is released; what it meets pauses it at once as the
// Dispatcher's pause (`pauseHeldRelease`), which a person's Resume overrules. 202 with the workflow
// and `pausedFor` (the references it was paused for; empty when nothing held it, or the pause
// failed — `paused` says which); 409 only for `NOT_AT_STOP_POINT` / `ALREADY_RELEASED`. `anyway`
// is accepted and changes nothing.
changeRequestsRouter.post(
  '/:id/release',
  validate({ params: idParamSchema, body: startBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const { anyway } = req.body as z.infer<typeof startBodySchema>;
      const { workflowId, heldBy } = await releaseChangeRequest(id, {
        by: actorId(actorOf(req)),
        acknowledged: anyway,
        command: true,
      });
      const paused = await pauseHeldRelease(id, heldBy);
      res.status(202).json({ workflowId, paused, pausedFor: heldBy.map((w) => w.ref) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

changeRequestsRouter.post(
  '/:id/grant-rounds',
  validate({ params: idParamSchema, body: grantGateBudgetBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const result = await grantGateBudget(
        id,
        req.body as GrantGateBudgetBody,
        actorId(actorOf(req)),
      );
      res.status(202).json({ data: result });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Phase 10 — pause / resume / cancel send the matching control signal to the
// CR workflow (and the active phase child while in `implementation`). They
// return 202; the authoritative status flip arrives over `cr.state.changed`.
for (const signal of ['pause', 'resume', 'cancel'] as const) {
  changeRequestsRouter.post(
    `/:id/${signal}`,
    validate({ params: idParamSchema }),
    async (req, res, next) => {
      try {
        const { id } = req.params as { id: string };
        // A person's Resume of a stepped-in change request is their carry-on
        // (04-join-any-session): the person's routes only; `sendControlSignal` is unchanged.
        const carried = signal === 'resume' ? await carryOnInstead(id, actorOf(req)) : null;
        if (carried !== null) {
          res.status(202).json({ data: carried });
          return;
        }
        const result = await sendControlSignal(id, signal, actorId(actorOf(req)));
        res.status(202).json({ data: result });
      } catch (error) {
        next(toHttpError(error));
      }
    },
  );
}

// The carry-on a person's Resume is when the run is parked on a step-in; null otherwise (a Resume
// as ever). A System's Resume never carries on a person's step-in.
async function carryOnInstead(
  id: string,
  actor: ReturnType<typeof actorOf>,
): Promise<{ workflowId: string; signal: 'carryOn' } | null> {
  if (actor.kind !== 'person') return null;
  const service = findStepInService();
  if (service === undefined) return null;
  const cr = await getChangeRequestService().findById(id);
  if (cr === null || (cr.status !== 'stepped_in' && cr.status !== 'paused')) return null;
  const carried = await service.carryOnParked(id, actor.sub).catch((error: unknown) => {
    if (error instanceof StepInRefusedError) {
      throw new HttpError(error.status, error.code, error.message, undefined, { cause: error });
    }
    throw error;
  });
  return carried === null ? null : { workflowId: workflowIdFor(id), signal: 'carryOn' };
}

// Operator redo — the one redo (`CrRecovery.redoFrom`): the run the page showed
// (`expectedRunId`, the preview's `runId`) is terminated and the next run starts
// at the step that hosts `activityType`, every step before it kept. 202 like the
// other control routes; the status flip arrives over `cr.state.changed`. Refused
// 409 (`CR_NOT_CONTROLLABLE`, the refusal's code and sentence), STALE among them
// when another run took the shown one's place.
changeRequestsRouter.post(
  '/:id/redo',
  validate({ params: idParamSchema, body: redoBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const body = req.body as RedoBody;
      const result = await redoFromStep(id, body, actorOf(req));
      res.status(202).json({ data: result });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Skip one step of the accepted plan (_plans/agent-cr-wait-note-and-step-handoff.md 5.2): the CR
// page's Skip, the one act `skip_step` sends too (`skipStep`) — recorded, then a running developer
// of that phase told or a park on its review gate or closer run again. 200 with what it did; a
// refusal (`SkipRefusedError`: a step done, a phase closed, skipped already, none such, not in
// flight) is 409 with its code.
changeRequestsRouter.post(
  '/:id/skip-step',
  validate({ params: idParamSchema, body: skipStepBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const body = req.body as SkipStepBody;
      const result = await skipStep({ changeRequestId: id, ...body, by: actorOf(req) });
      res.status(200).json({ data: { did: result.did, says: result.says } });
    } catch (error) {
      if (error instanceof SkipRefusedError) {
        next(new HttpError(409, error.code, error.message, undefined, { retriable: false }));
        return;
      }
      next(toHttpError(error));
    }
  },
);

// What a redo would replace (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a): the steps that run again, the documents, verdicts, tickets and phases
// it clears, the branch it resets, the token the redo is sent with, and the run
// it would replace (`runId`, sent back as `expectedRunId`). Refused as the redo
// would be.
changeRequestsRouter.get(
  '/:id/redo/preview',
  validate({ params: idParamSchema, query: redoPreviewQuerySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const { activityType, phaseId } = req.query as RedoPreviewQuery;
      res.json({ data: await redoPreview(id, activityType, phaseId) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Every step of the change request's frozen pipeline, each with whether a redo
// from it would be refused now and why, and the run a redo would replace
// (`runId`, the page's `expectedRunId`; null when there is none): the page's
// "Redo from here" on every step row and the control bar's Restart
// (_plans/one-redo-always-available.md, Phase 4).
changeRequestsRouter.get(
  '/:id/redo/steps',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      res.json({ data: await redoStepsOf(id) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The change request's redo requests, newest first (9a "Screens"): its page's
// activity history lists who asked, which step, the instructions, what it
// reset and whether the update from main merged.
changeRequestsRouter.get(
  '/:id/redo/requests',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      res.json({ data: await redoRequestsOf(id) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Operator override of the review gate the CR is parked on
// (_plans/review-override.md): the gate counts as passed and the run moves on.
// 202 like the other control routes; the status flip arrives over
// `cr.state.changed`, the record as `cr.gate.overridden`.
changeRequestsRouter.post(
  '/:id/override-review',
  validate({ params: idParamSchema, body: overrideReviewBodySchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const { reason, expected } = req.body as OverrideReviewBody;
      const userId = actorId(actorOf(req));
      const result = await overrideReview(id, reason, userId, undefined, expected);
      res.status(202).json({ data: result });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The merge conflict tool (_plans/merge-conflict-with-main.md 4.1): a merge conflict with the
// target branch read whole, a person's decision per conflict, Claude asked again, and the merge
// (then Resume). The control routes' guard; every refusal a 409 (a decision the conflict does
// not take, a 422).
changeRequestsRouter.get(
  '/:id/base-conflict',
  validate({ params: idParamSchema }),
  getBaseConflictHandler,
);
changeRequestsRouter.post(
  '/:id/base-conflict/items/:itemId/decision',
  validate({ params: baseConflictItemParamSchema, body: decideConflictBodySchema }),
  decideConflictHandler,
);
changeRequestsRouter.post(
  '/:id/base-conflict/propose',
  validate({ params: idParamSchema, body: baseConflictRefSchema }),
  proposeAgainHandler,
);
changeRequestsRouter.post(
  '/:id/base-conflict/merge',
  validate({ params: idParamSchema, body: baseConflictRefSchema }),
  mergeBaseConflictHandler,
);

// Current workflow state and its exact projection identity; available with the worker down.
// The standard API auth applies, as on the snapshot.
changeRequestsRouter.get(
  '/:id/workflow-status',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const result = await workflowStatus(id);
      res.json({ data: result });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);
