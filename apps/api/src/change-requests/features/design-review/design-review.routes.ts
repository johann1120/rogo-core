// The design-review HTTP surface (web-review-surface §3, machinery §5.2),
// CR-nested beside the assessment and session routes so authorization stays
// symmetric with the CR routes:
//   GET  /change-requests/:id/tickets/:ticketId/design-review/state
//   POST /change-requests/:id/tickets/:ticketId/design-review/verdict
//
// The GET assembles what the reviewer reads: the current revision's rendered
// documents redlined against the previous one, the structured alternatives
// and traceability from the design payload, and the must-answer questions
// that gate approval (req §21).
//
// The POST is the two-beat write `AgentSessionService.submit` established.
// Beat 1 merges the structured verdict onto the review record — durable
// FIRST, so a crash between the beats leaves "what exactly did I approve" on
// disk rather than nowhere. Beat 2 resolves the ticket and delivers the
// verdict in the `submitHumanVerdict` signal payload; the workflow's gate
// interpreter is untouched, because it only ever reads `decision`/`comments`.
//
// Deliberately NOT `recordVerdictOnActivity`: that writes `shape:
// 'human_verdict'`, and `reviewDecisionOf` does not recognise that shape — a
// review record stamped with it would be invisible to the decision-memory
// promotion that req §24 hangs off an approved design review. Beat 1 already
// writes the same read-model summary line under the shape the gate reads.

import { type DesignReviewVerdict, storedDesignReviewVerdictSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { Request, Response } from 'express';
import { requireTicketOnCr } from '../../../agent-execution/features/interactive-tickets/interactive-sessions.routes.js';
import { getLogger } from '../../../logger.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import {
  ChangeRequestNotFoundError,
  InteractiveTicketNotFoundError,
} from '../../../shared/core/domain/errors.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  alternativesOf,
  DESIGN_REVIEW_SOURCES,
  type DesignRevision,
  detailedTraceabilityOf,
  highLevelDesignOf,
  redlineDocuments,
  selectMustAnswer,
  traceabilityOf,
} from '../../core/design-review/index.js';
import { readDoerDelivery, readReviewerVerdict } from '../../core/doer-reviewer/delivery.js';
import { workflowIdFor } from '../../core/domain/workflow-id.js';
import { InvalidDeliverableError } from '../../core/human-loop/deliver-verdict.js';
import {
  AskTicketRefusedError,
  designReviewProducerOfTicket,
  designReviewVerdict,
  loadDesignRevisions,
  NoDesignRevisionError,
  StaleRevisionError,
  TicketNotPendingError,
  TicketNotReconciledError,
} from '../../core/human-loop/ticket-decision.js';
import { getArtifactPersister } from '../../core/ports/ArtifactPersister.port.js';
import { getPriorOutputReader } from '../../core/ports/PriorOutputReader.port.js';
import { WorkflowSignalError } from '../../core/reconcile/reconcile-ticket.js';

// `structuredVerdict` is where the full verdict lives on the review record,
// BESIDE the gate's `decision`/`comments` rather than inside them
// (machinery §5.2). The key is spelled literally at both ends below so the
// read and the write cannot drift apart through a renamed constant.

export async function getDesignReviewStateHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  const ticket = await requireTicketOnCr(id, ticketId);
  // The design this review is of (_plans/mvp-rework/07-design-split.md): the architect's
  // high-level design, or the detailed design. Each picks the fields the surface shows.
  const producer = designReviewProducerOfTicket(ticket.activityType);
  const highLevel = producer === DESIGN_REVIEW_SOURCES.design;
  const { current, previous } = await loadRevisions(id, producer);

  const persisted = await getArtifactPersister()
    .readOutputData(ticket.activityRecordId)
    .catch((error: unknown) => {
      // The page shows no verdict, as before; why is said.
      getLogger().warn(
        { changeRequestId: id, activityRecordId: ticket.activityRecordId, err: error },
        'design_review.output_unreadable',
      );
      return null;
    });
  const verdict = readStructuredVerdict(persisted);
  // The triage's requester questions were answered at the high-level review: the detail's
  // must-answer questions are its own open questions only.
  const triage = highLevel
    ? await getPriorOutputReader().latestOutput(id, DESIGN_REVIEW_SOURCES.triage)
    : null;
  // A high-level design's requirements are verified in the detailed design (design-levels-adoption
  // 5.2): its traceability reads the delivered one's verification, none before it is delivered.
  const detailed = highLevel
    ? await getPriorOutputReader().latestOutput(id, DESIGN_REVIEW_SOURCES.detailed)
    : null;

  res.json({
    data: {
      revisionId: current.revisionId,
      priorRevisionId: previous?.revisionId ?? null,
      documents: Object.keys(current.renderedDocuments),
      // `disposition` is always null here: the per-section verbs are the
      // surface's own state and get their own route; the shape carries the
      // field so the client parses one section type, not two.
      sections: redlineDocuments(
        current.renderedDocuments,
        previous?.renderedDocuments ?? null,
      ).map((section) => ({ ...section, disposition: null })),
      // A detailed design weighs no alternatives and draws no high-level design: those are the
      // high-level design's.
      alternatives: highLevel ? alternativesOf(current.payload) : [],
      traceability: highLevel
        ? traceabilityOf(current.payload, payloadOf(detailed))
        : detailedTraceabilityOf(current.payload),
      // The one-click high-level design (high-level-design 8.1): `highLevel` with the parent
      // fields its views draw from; null for a design recorded before it.
      highLevelDesign: highLevel ? highLevelDesignOf(current.payload) : null,
      mustAnswer: selectMustAnswer({
        designPayload: current.payload,
        triageOutput: triage,
        answers: verdict?.mustAnswer ?? [],
        answeredAt: ticket.resolvedAt?.toISOString() ?? null,
      }),
      verdict,
    },
  });
}

export async function submitDesignReviewVerdictHandler(req: Request, res: Response): Promise<void> {
  const { id, ticketId } = req.params as { id: string; ticketId: string };
  const verdict = req.body as DesignReviewVerdict;
  // The ticket-decision service (_plans/change-request-agent-interface.md 4.1) — the same one the
  // resolve route and the agent interface's `design_review_verdict` call.
  try {
    const decided = await designReviewVerdict({
      changeRequestId: id,
      ticketId,
      verdict,
      by: actorOf(req),
    });
    res.status(202).json({
      data: {
        ticketId,
        revisionId: decided.revisionId,
        verdict: decided.verdict,
        decision: decided.decision,
      },
    });
  } catch (error) {
    throw designReviewHttpError(error, ticketId, id);
  }
}

// The ticket-decision service's refusals as this route has always answered them.
function designReviewHttpError(error: unknown, ticketId: string, crId: string): unknown {
  const read = revisionsHttpError(error);
  if (read !== null) return read;
  if (error instanceof InteractiveTicketNotFoundError) {
    return notFound('InteractiveTicket', ticketId);
  }
  if (error instanceof AskTicketRefusedError) {
    return new HttpError(409, 'ASK_TICKET', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof TicketNotPendingError) {
    return new HttpError(
      409,
      'TICKET_ALREADY_RESOLVED',
      `ticket ${ticketId} is '${error.status}'`,
      undefined,
      { retriable: false, remediation: 'the review has already been decided; re-read its state' },
    );
  }
  if (error instanceof StaleRevisionError) {
    return new HttpError(
      409,
      'STALE_REVISION',
      error.message,
      { submitted: error.submitted, current: error.current },
      {
        retriable: false,
        remediation: 're-read the review state and re-submit against the current revision',
        cause: error,
      },
    );
  }
  if (error instanceof InvalidDeliverableError) {
    return new HttpError(
      400,
      'INVALID_VERDICT',
      error.message,
      { reasons: error.reasons },
      { cause: error },
    );
  }
  if (error instanceof TicketNotReconciledError) {
    // The verdict is in git but its contract refused it (a must-answer question walked past, a
    // comment anchored nowhere). The ticket stays pending with the reasons on the record; the
    // reviewer posts again.
    if (error.state === 'invalid') {
      return new HttpError(422, 'INVALID_VERDICT', 'the contract refused this verdict', {
        reasons: error.reasons,
      });
    }
    return new HttpError(500, 'DELIVERABLE_NOT_RECONCILED', error.message, undefined, {
      cause: error,
    });
  }
  if (error instanceof WorkflowSignalError) {
    // The verdict is durable in git and the ticket stays PENDING — the next reconcile sweep
    // retries the signal — but the caller MUST learn the workflow has not got it yet.
    getLogger().warn(
      { workflowId: workflowIdFor(crId), error },
      'design_review.verdict.signal_failed',
    );
    return new HttpError(
      502,
      'WORKFLOW_SIGNAL_FAILED',
      'the verdict is committed but the workflow could not be signalled; the ticket stays pending and the next reconcile sweep retries',
      undefined,
      {
        retriable: true,
        remediation:
          'the verdict is in git; the reconcile sweep re-signals once the worker is reachable',
      },
    );
  }
  return error;
}

// ── shared reads ───────────────────────────────────────────────────────────

async function loadRevisions(
  crId: string,
  producer: string,
): Promise<{ current: DesignRevision; previous: DesignRevision | null }> {
  try {
    return await loadDesignRevisions(crId, producer);
  } catch (error) {
    throw revisionsHttpError(error) ?? error;
  }
}

// The revisions read's refusals: no change request → 404, no design yet → 404 NO_DESIGN_REVISION.
function revisionsHttpError(error: unknown): HttpError | null {
  if (error instanceof ChangeRequestNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  }
  if (error instanceof NoDesignRevisionError) {
    return new HttpError(404, 'NO_DESIGN_REVISION', error.message, undefined, {
      retriable: true,
      remediation: 'wait for the design activity to render its documents',
      cause: error,
    });
  }
  return null;
}

// The persisted verdict is opaque JSON by the time it comes back out of the
// record, so it is re-validated rather than trusted: a shape the schema no
// longer accepts reads as "no verdict yet" instead of poisoning the surface.
function readStructuredVerdict(
  outputData: Record<string, unknown> | null,
): DesignReviewVerdict | null {
  // The verdict as the review's own record holds it (its `structuredVerdict` copy in the legacy
  // layout, its payload in the delivery layout).
  const raw =
    outputData === null ? null : readReviewerVerdict(outputData).read.payloads.verdictOnly;
  if (raw === null) return null;
  const parsed = storedDesignReviewVerdictSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export { designReviewVerdictSchema } from '@rogo/api-schemas';

// A stored output's payload; null when it has none.
function payloadOf(output: Record<string, unknown> | null): Record<string, unknown> | null {
  const payload = output === null ? null : readDoerDelivery(output).read.payloads.stored;
  return isRecord(payload) ? payload : null;
}
