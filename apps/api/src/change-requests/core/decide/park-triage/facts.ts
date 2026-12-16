import { readCrStateView } from '../../pipeline/read-cr-state-view.js';
// A park's facts read through the ports every adapter already implements
// (_plans/jev/jev-pilots-implementation.md 4.1): the change request, its parks and status changes
// (the event log), its records, its frozen definitions, its phases and its customer. The
// production `IParkFacts` and the fake both read them here, so the integration harness triages
// a park from the same rows the snapshot derives the page's problem from.

import { getAgentTraceRepository } from '../../../../agent-execution/core/ports/AgentTraceRepository.port.js';
import { getOrgDirectory } from '../../../../organization/core/ports/OrgDirectory.port.js';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import { getEventLogRepository } from '../../../../shared/core/ports/EventLogRepository.port.js';
import { currentRunRecordsOf } from '../../domain/run-history-scope.js';
import type { WorkflowEventType } from '../../domain/workflow.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../ports/PhaseService.port.js';
import type { ParkFacts } from '../ports/ParkFacts.port.js';
import { withProjectedParks } from './history.js';

// As many of each event type as the snapshot reads.
const MAX_EVENTS = 1000;

// The event types a park, its problem and its current-ness are read from.
export const PARK_EVENT_TYPES: readonly WorkflowEventType[] = [
  'cr.blocked',
  'cr.gate.max_cycles',
  'cr.state.changed',
];

export async function parkEventsOf(changeRequestId: string): Promise<EventLogRow[]> {
  const log = getEventLogRepository();
  const rows = await Promise.all(
    PARK_EVENT_TYPES.map((type) => log.findByCrAndType(changeRequestId, type, MAX_EVENTS)),
  );
  return withProjectedParks(rows.flat());
}

export async function readParkFacts(changeRequestId: string): Promise<ParkFacts | null> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) return null;
  const [events, records, definition, phases, customerId, view] = await Promise.all([
    parkEventsOf(cr.id),
    // The park is the current run's: an earlier run's records never explain it (5.1).
    currentRunRecordsOf(cr.id),
    getChangeRequestService().readDefinition(cr.id),
    getPhaseService().findByCrId(cr.id),
    getOrgDirectory().customerOfRepository(cr.repositoryId),
    readCrStateView(cr.id),
  ]);
  if (view === null) return null;
  const customer = customerId === null ? null : await getOrgDirectory().customer(customerId);
  return {
    view,
    changeRequest: {
      id: cr.id,
      status: view.status,
      title: cr.title,
      requirements: cr.requirements ?? null,
    },
    scope: {
      clientId: customer?.clientId ?? null,
      customerId,
      repositoryId: cr.repositoryId,
    },
    events,
    records: records.map((r) => ({
      id: r.id,
      phaseId: r.phaseId,
      activityType: r.activityType,
      status: r.status,
      deliveryError: r.deliveryError ?? null,
      inputData: r.inputData,
      outputData: r.outputData,
      createdAt: r.createdAt,
    })),
    definition: definition === null ? null : { cr: definition.cr, phase: definition.phase },
    phases: phases.map((p) => ({
      id: p.id,
      number: p.phaseNumber,
      name: p.phaseName,
      description: p.description,
    })),
  };
}

// The last turns of a record that kept their text, oldest first.
export async function readLastTurns(activityRecordId: string, limit: number): Promise<string[]> {
  const turns = await getAgentTraceRepository().listTurnsForActivity(activityRecordId);
  return turns
    .toSorted((a, b) => a.turnIndex - b.turnIndex)
    .map((t) => t.text)
    .filter((text): text is string => text !== null && text.trim() !== '')
    .slice(-limit);
}
