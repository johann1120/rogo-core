import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../../change-requests/core/domain/workflow.js';
import type { EventLogEntityType } from './event-log.js';

// `''` (what a CR-less event carries) and a missing id are both absent.
export function presentId(id: string | undefined): string | null {
  return id === undefined || id === '' ? null : id;
}

function stringField(data: Record<string, unknown>, key: string): string | null {
  // eslint-disable-next-line security/detect-object-injection -- `key` is one of this file's literal field names
  const value = data[key];
  return typeof value === 'string' ? presentId(value) : null;
}

const WORK_SIGNAL_PREFIX = 'work.signal.';
const PROPOSAL_DECIDED = 'work.signal.proposal_decided';

export function resolveEntityType(type: WorkflowEventType): EventLogEntityType {
  // Widened so the `work.signal.*` names compare whatever the union holds.
  const name: string = type;
  if (name === PROPOSAL_DECIDED) return 'work_item_proposal';
  if (name.startsWith(WORK_SIGNAL_PREFIX)) return 'work_item';
  if (type.startsWith('cr.activity.')) return 'activity_record';
  // `cr.step.reported` carries a developer's own `activityRecordId` alongside
  // its `phaseId` (provenance, not identity) — the phase is the entity a
  // step report belongs to, same as `cr.phase.*`.
  if (type.startsWith('cr.phase.') || type.startsWith('cr.step.')) return 'implementation_phase';
  if (type.startsWith('cr.state.') || type.startsWith('cr.workflow.')) return 'change_request';
  if (type.startsWith('cr.gate.')) return 'change_request';
  return 'workflow';
}

export function resolveEntityId(event: WorkflowEvent): string | null {
  const data = event.data;
  // A work signal's entity is what it is about — never its subject CR, which
  // the event carries in its own column.
  const entityType = resolveEntityType(event.type);
  if (entityType === 'work_item_proposal') return stringField(data, 'proposalId');
  if (entityType === 'work_item') return stringField(data, 'workItemId');
  // An `implementation_phase`-typed event's entity IS the phase — checked
  // first so `cr.step.reported`'s own `activityRecordId` (provenance, not
  // this event's entity) never wins over its `phaseId`.
  if (entityType === 'implementation_phase') {
    return (
      stringField(data, 'phaseId') ?? presentId(event.phaseId) ?? presentId(event.changeRequestId)
    );
  }
  return (
    stringField(data, 'activityRecordId') ??
    stringField(data, 'phaseId') ??
    presentId(event.phaseId) ??
    presentId(event.changeRequestId)
  );
}

// Store field strings rather than reserializing the data after a database JSON round-trip.
// In particular, an absent wire eventId remains the empty string, separate from the internal id.
export function encodeEventEnvelope(event: WorkflowEvent): string {
  return JSON.stringify([
    'type',
    event.type,
    'correlationId',
    event.correlationId,
    'changeRequestId',
    event.changeRequestId,
    'phaseId',
    event.phaseId ?? '',
    'occurredAt',
    event.occurredAt,
    'data',
    JSON.stringify(event.data),
    'eventId',
    event.eventId ?? '',
  ]);
}

export function decodeEventEnvelope(envelope: string): string[] {
  const fields: unknown = JSON.parse(envelope);
  if (
    !Array.isArray(fields) ||
    fields.length !== 14 ||
    !fields.every((field: unknown) => typeof field === 'string')
  ) {
    throw new Error('Invalid event transport envelope');
  }
  const names = [
    'type',
    'correlationId',
    'changeRequestId',
    'phaseId',
    'occurredAt',
    'data',
    'eventId',
  ];
  if (!names.every((name, index) => fields[index * 2] === name))
    throw new Error('Invalid event transport fields');
  return fields;
}
