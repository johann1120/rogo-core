import { type CrEvidenceRef, crProgressStateSchema, crStateParkSchema } from '@rogo/api-schemas';
import type { EventLogRow } from '../../../../shared/core/domain/event-log.js';
import { isInterruptionCode, type WorkflowStepRow } from '../../domain/workflow.js';
import { getActivityRecordRepository } from '../../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getCrEvidence } from '../../ports/CrEvidence.port.js';

export const eventParkSchema = crStateParkSchema.partial({ recordIds: true });

// Historical labels retain their existing shape. A v9 park is read from the archived checkpoint
// event and its immutable evidence; this never supplies current state to a reader or control.
export async function projectedParkEvent(event: EventLogRow): Promise<EventLogRow | null> {
  if (event.eventType !== 'cr.state.changed' || event.eventData['park'] == null) return null;
  // A park as its event names it: its record ids where the store derived them (one-cr-store 8.4).
  const park = eventParkSchema.parse(event.eventData['park']);
  const position = crProgressStateSchema.shape.position.parse(event.eventData['position']);
  const definition = await getChangeRequestService().readDefinition(event.changeRequestId);
  if (definition === null) throw new Error('Archived park has no frozen definition');
  const stepId = park.stepKey.slice(park.stepKey.indexOf('/') + 1);
  const row = (position.phaseId === null ? definition.cr : definition.phase).steps.find(
    (step) => step.id === stepId,
  );
  if (row === undefined) throw new Error('Archived park step is absent from its frozen definition');
  const reasonData = await archivedReason(event.changeRequestId, park.reasonRef);
  const person = ['verdict_wait', 'ask_wait', 'stop_point', 'preview_wait', 'stepped_in'].includes(
    park.kind,
  );
  const closer = park.kind === 'closer' ? reasonData['closer'] : undefined;
  const producer = producerOf(
    row,
    (position.phaseId === null ? definition.cr : definition.phase).steps,
    closer,
  );
  return {
    ...event,
    id: `${event.id}:park`,
    eventId: park.id,
    eventType: 'cr.blocked',
    occurredAt: new Date(park.since),
    entityId: position.phaseId ?? event.changeRequestId,
    eventData: {
      stepIndex: row.stepIndex,
      activityType: position.activityType,
      reason: typeof reasonData['reason'] === 'string' ? reasonData['reason'] : null,
      blockKind: person ? 'human' : 'error',
      ranOutOfCycles: park.kind === 'exhausted',
      ...(isInterruptionCode(park.cause.code) && { cause: 'interrupted' }),
      ...(producer === null
        ? {}
        : {
            gate: {
              phaseId: position.phaseId,
              producer,
              ...(closer === undefined ? {} : { closer }),
            },
          }),
    },
  };
}

function producerOf(
  row: WorkflowStepRow,
  steps: readonly WorkflowStepRow[],
  closer: unknown,
): string | null {
  if (row.kind === 'gate_cycle') return row.config.producerActivityType;
  if (closer === undefined) return null;
  const preceding = steps
    .filter((step) => step.kind === 'gate_cycle' && step.stepIndex < row.stepIndex)
    .toSorted((a, b) => a.stepIndex - b.stepIndex)
    .at(-1);
  return preceding?.kind === 'gate_cycle' ? preceding.config.producerActivityType : null;
}

async function archivedReason(
  crId: string,
  ref: CrEvidenceRef | null,
): Promise<Record<string, unknown>> {
  let reasonData: Record<string, unknown> = {};
  if (ref !== null && ref.kind === 'activity_record') {
    const records = await getActivityRecordRepository().listForChangeRequest(crId);
    const record = records.find((candidate) => candidate.id === ref.id);
    if (record === undefined) throw new Error('Archived park record is missing');
    reasonData = { reason: record.errorMessage, ...record.outputData };
  } else if (ref !== null && ['record_bundle', 'failed_list', 'event'].includes(ref.kind)) {
    reasonData = await getCrEvidence().load(crId, ref.id);
  }
  if (ref?.field !== undefined) {
    const field = reasonData[ref.field];
    if (typeof field === 'string') reasonData = { reason: field };
    else if (field !== null && typeof field === 'object' && !Array.isArray(field))
      reasonData = field as Record<string, unknown>;
    else reasonData = {};
  }
  return reasonData;
}

export async function withProjectedParks(events: readonly EventLogRow[]): Promise<EventLogRow[]> {
  const parks = await Promise.all(events.map((event) => projectedParkEvent(event)));
  const seen = new Set<string>();
  return [...events, ...parks.filter((row): row is EventLogRow => row !== null)].filter((row) => {
    if (row.eventType !== 'cr.blocked' || row.eventId == null) return true;
    if (seen.has(row.eventId)) return false;
    seen.add(row.eventId);
    return true;
  });
}
