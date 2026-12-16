// Capture one CR's immutable current checkpoint alongside its chronological
// historical events. Event metadata describes the path; the projection owns progress.

import type { CrStatus } from '@rogo/api-schemas';
import { getEventLogRepository } from '../../../shared/core/ports/EventLogRepository.port.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import type { WorkflowEventType } from '../../core/domain/workflow.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { type CrStateProjection, getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { statusOf } from '../../core/state/index.js';

const EPOCH = new Date(0);
const MAX_EVENTS = 100_000;

export interface CrTraceEvent {
  type: WorkflowEventType;
  data: Record<string, unknown>;
  occurredAt: string;
}

export interface CrTrace {
  crId: string;
  crNumber: number | null;
  slug: string | null;
  title: string | null;
  finalStatus: CrStatus;
  checkpoint: CrStateProjection;
  // Historical header metadata only; current progress never derives from events.
  initialStatus: string;
  eventCount: number;
  // Chronological (occurredAt-ascending) event facts — the exact sequence.
  events: CrTraceEvent[];
  // The status-transition path derived from the log — what wedged/resolved it.
  transitions: { from: string; to: string }[];
}

/**
 * Reconstruct one CR's trace. Throws a structured notFound for an unknown CR
 * (no silent empty trace). The returned trace is everything the pure regression
 * generator needs — nothing more.
 */
export async function reconstructCrTrace(crId: string): Promise<CrTrace> {
  const cr = await getChangeRequestService().findById(crId);
  if (!cr) throw notFound('ChangeRequest', crId);

  const checkpoint = await getCrStateReader().read(crId);
  if (checkpoint === null) throw new Error(`missing CR checkpoint for ${crId}`);
  const rows = await getEventLogRepository().findByCrSince(crId, EPOCH, MAX_EVENTS);
  const sorted = rows.toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const events: CrTraceEvent[] = sorted.map((r) => ({
    type: r.eventType,
    data: r.eventData,
    occurredAt: r.occurredAt.toISOString(),
  }));

  const transitions: { from: string; to: string }[] = [];
  for (const e of events) {
    if (e.type !== 'cr.state.changed') continue;
    const from = e.data['fromStatus'];
    const to = e.data['toStatus'];
    if (typeof from === 'string' && typeof to === 'string') transitions.push({ from, to });
  }

  // Header metadata: where the log's transition path begins (else the row status,
  // when there are no transitions to derive it from).
  const initialStatus = transitions[0]?.from ?? cr.status;

  return {
    crId,
    crNumber: cr.crNumber,
    slug: cr.slug,
    title: cr.title,
    finalStatus: statusOf(checkpoint.state),
    checkpoint,
    initialStatus,
    eventCount: events.length,
    events,
    transitions,
  };
}
