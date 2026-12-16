import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { loadCrStateView } from '../../../change-requests/core/pipeline/read-cr-state-view.js';

// J4 — the invariant ORACLE: a thin orchestrator that gathers one CR's evidence
// through existing ports and runs the pure `core/domain/invariants` predicates
// over it. Two modes ride the SAME definition: the on-demand oracle (the debug
// endpoint / MCP diagnose / a test) and the continuous InvariantMonitor sweep.
//
// The debug endpoint that exposes this is behind the standard /api auth
// (AUTH_BYPASS in dev); E1 (redaction + healthAuth) is the hard gate before any
// customer-facing exposure — same posture as the other debug surfaces.

import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getCrStateReader } from '../../../change-requests/core/ports/CrStateReader.port.js';
import { getEventLogRepository } from '../../../shared/core/ports/EventLogRepository.port.js';
import {
  type CrEventFacts,
  checkCrInvariants,
  type InvariantViolation,
} from '../../core/domain/invariants.js';

// The whole event log for one CR — from the epoch, capped generously. A CR's
// lifetime event count is small (hundreds), so one read is fine.
const EPOCH = new Date(0);
const MAX_EVENTS = 100_000;

/**
 * Run every applicable invariant over one CR's live evidence. Returns all
 * violations (empty === healthy): the event-log + snapshot-status invariants
 * (legal edges, parity, terminal, blocked-has-blocker) via the pure aggregator.
 */
export async function checkCrInvariantsForCr(crId: string): Promise<InvariantViolation[]> {
  const projection = await getCrStateReader().read(crId);
  if (projection === null) {
    if ((await getChangeRequestService().findById(crId)) === null) return [];
    return [{ invariant: 'cr-state', changeRequestId: crId, message: 'Missing state projection' }];
  }
  const rows = await getEventLogRepository().findByCrSince(crId, EPOCH, MAX_EVENTS);
  const events: CrEventFacts[] = rows
    .filter((row) => {
      const generation = row.eventData['generation'];
      const seq = row.eventData['seq'];
      return (
        typeof generation !== 'number' ||
        generation < projection.generation ||
        (generation === projection.generation && (typeof seq !== 'number' || seq <= projection.seq))
      );
    })
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
    // `occurredAt` names an edge for the monitor's report-once latch (`invariantMonitor.ts`).
    .map((row) => ({
      type: row.eventType,
      data: row.eventData,
      occurredAt: row.occurredAt.toISOString(),
    }));
  const [cr, definition, pendingTickets] = await Promise.all([
    getChangeRequestService().findById(crId),
    getChangeRequestService().readDefinition(crId),
    getInteractiveTicketService().listPendingForCr(crId),
  ]);
  const view = await loadCrStateView(projection, definition);
  return checkCrInvariants({
    changeRequestId: crId,
    events,
    state: projection.state,
    pendingTickets,
    expectedTicketIds: view.currentTicketIds,
    ...(cr === null ? {} : { snapshotStatus: cr.status }),
    phases: {
      completed: projection.state.phases.filter((phase) => phase.status === 'completed').length,
      total: projection.state.phases.length,
    },
  });
}
