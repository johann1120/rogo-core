// Handlers for the Phase 6 UI-facing read endpoints.
//   GET /:id/snapshot — first-paint read model
//   GET /:id/events?since=… — reconnection replay

import type { WorkflowEventOnWire } from '@rogo/api-schemas';
import type { Request, Response } from 'express';
import { EVENTS_REPLAY_MAX_AGE_HOURS } from '../../platform/core/domain/settings/events-plumbing.js';
import { getSettings } from '../../platform/core/ports/Settings.port.js';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { EventReplayWindowError } from '../../shared/core/domain/errors.js';
import type { EventLogRow } from '../../shared/core/domain/event-log.js';
import { getEventLogRepository } from '../../shared/core/ports/EventLogRepository.port.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { fileOf, stepFilesOf } from '../core/deliverables/cr-documents.js';
import { readAttemptReviewEvidence } from '../core/doer-flows/doer-review-and-do/evidence-store.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrSnapshotService } from '../core/ports/CrSnapshotService.port.js';

export async function getSnapshotHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  // The one snapshot read with a real person behind it — its open tickets carry
  // a VS Code deep link into THIS viewer's own worktree.
  const actor = actorOf(req);
  const snapshot = await getCrSnapshotService().getSnapshot(
    id,
    actor.kind === 'person' ? { userId: actor.sub } : null,
  );
  if (!snapshot) throw notFound('ChangeRequest', id);
  res.json({ data: snapshot });
}

export async function getFileHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const {
    path: relPath,
    committed,
    activityRecordId,
  } = req.query as { path?: string; committed?: string; activityRecordId?: string };
  res.json({
    data: await fileOf(id, {
      // Absent is the empty path: the same 400.
      path: relPath ?? '',
      committed: committed === '1' || committed === 'true',
      ...(activityRecordId === undefined ? {} : { activityRecordId }),
    }),
  });
}

export async function getStepFilesHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const { stepKey, activityRecordId } = req.query as {
    stepKey?: string;
    activityRecordId?: string;
  };
  // Absent is the empty key: the same 400.
  res.json({ data: await stepFilesOf(id, stepKey ?? '', activityRecordId) });
}

export async function reviewEvidenceOf(changeRequestId: string, recordId: string) {
  const evidence = await readAttemptReviewEvidence(changeRequestId, recordId);
  if (evidence === null) throw notFound('ReviewEvidence', recordId);
  return evidence;
}

export async function getReviewEvidenceHandler(req: Request, res: Response): Promise<void> {
  const { id, recordId } = req.params as { id: string; recordId: string };
  res.json({ data: await reviewEvidenceOf(id, recordId) });
}

// The default page and its ceiling: `crEventsQuerySchema`'s, so a caller
// outside HTTP gets what the route would give it.
const EVENTS_DEFAULT_LIMIT = 500;
const EVENTS_MAX_LIMIT = 1000;

// The CR's events newer than `since`, oldest first — the reconnection replay
// without HTTP (`/:id/events` and the agent interface's `cr_events`). `since`
// absent reads the whole replay window (EVENTS_REPLAY_MAX_AGE_HOURS); `limit`
// absent, not finite or below 1 is 500, and above 1000 is 1000. Throws 400
// `INVALID_SINCE` for a timestamp that does not parse, `EventReplayWindowError`
// for one older than the window, `notFound` for an unknown CR.
//
// Each event carries its stable `id` (its event_log row's); `types`, when given, keeps only those
// event types, filtered in the query before the page is cut (_plans/failure-logging-and-diagnosis.md,
// 6.5). The replay route leaves the id out (`getEventsHandler`).
export async function eventsOf(
  changeRequestId: string,
  opts: {
    readonly since?: string | Date;
    readonly limit?: number;
    readonly types?: readonly string[];
  } = {},
): Promise<CrEventOnWire[]> {
  const sinceDate = opts.since === undefined ? undefined : new Date(opts.since);
  if (sinceDate !== undefined && Number.isNaN(sinceDate.getTime())) {
    throw Object.assign(new Error('`since` is not a valid ISO 8601 timestamp'), {
      statusCode: 400,
      code: 'INVALID_SINCE',
    });
  }
  // Live (settings-registry 6.2): read per request, so a global override applies at once.
  const maxAgeHours = await getSettings().get(EVENTS_REPLAY_MAX_AGE_HOURS);
  const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);
  if (sinceDate !== undefined && sinceDate < cutoff) {
    throw new EventReplayWindowError(maxAgeHours);
  }

  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw notFound('ChangeRequest', changeRequestId);

  const limit =
    opts.limit === undefined || !Number.isFinite(opts.limit) || opts.limit < 1
      ? EVENTS_DEFAULT_LIMIT
      : Math.min(EVENTS_MAX_LIMIT, Math.trunc(opts.limit));
  const rows = await getEventLogRepository().findByCrSince(
    changeRequestId,
    sinceDate ?? cutoff,
    limit,
    opts.types,
  );
  return rows.map((row) => wireOf(row));
}

// An event as the wire carries it, with its id.
export type CrEventOnWire = WorkflowEventOnWire & { id: string };

function wireOf(row: EventLogRow): CrEventOnWire {
  return {
    id: row.id,
    type: row.eventType,
    correlationId: row.correlationId,
    changeRequestId: row.changeRequestId,
    phaseId: null,
    occurredAt: row.occurredAt.toISOString(),
    data: row.eventData,
  };
}

// One event of the change request by its id, whatever its age — the replay window bounds a
// page, not a lookup by id. Null when the change request has no such event; `notFound` for an
// unknown CR.
export async function eventOf(
  changeRequestId: string,
  eventId: string,
): Promise<CrEventOnWire | null> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (!cr) throw notFound('ChangeRequest', changeRequestId);
  const row = await getEventLogRepository().findOneForCr(changeRequestId, eventId);
  return row === null ? null : wireOf(row);
}

export async function getEventsHandler(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const { since, limit } = req.query as unknown as { since: string; limit: number };
  // The replay route's rows stay as the live fanout sends them: no id.
  const events = await eventsOf(id, { since, limit });
  res.json({
    data: events.map(
      (event): WorkflowEventOnWire => ({
        type: event.type,
        correlationId: event.correlationId,
        changeRequestId: event.changeRequestId,
        phaseId: event.phaseId,
        occurredAt: event.occurredAt,
        data: event.data,
      }),
    ),
  });
}
