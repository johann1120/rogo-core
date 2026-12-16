// Event log persistence shapes. Written by the archiver consumer; read by
// the reconnect-replay endpoint. Stays in core/ so adapters + ports speak
// the same dialect without leaking Prisma.

import type { WorkflowEventType } from '../../../change-requests/core/domain/workflow.js';

export type EventLogEntityType =
  | 'change_request'
  | 'activity_record'
  | 'implementation_phase'
  // A `work.signal.*` event's subject when there is no change request: the
  // work item, or the proposal a `proposal_decided` decides.
  | 'work_item'
  | 'work_item_proposal'
  | 'workflow';

export interface EventLogCreateInput {
  // The workflow's deterministic event id, or null for events published
  // outside a workflow. Unique in event_log: a second row with the same id is
  // dropped, which is what makes `publishEventFn` safe to retry.
  eventId: string | null;
  eventType: WorkflowEventType;
  // Null for an event about no change request (a `work.signal.*` without a
  // subject CR, `run_analysis.answered`). Never `''`: the column is a uuid,
  // and Postgres refuses `''` as one.
  changeRequestId: string | null;
  correlationId: string;
  occurredAt: Date;
  entityType: EventLogEntityType;
  // Null when the event names no entity; never `''`, for the same reason.
  entityId: string | null;
  eventData: Record<string, unknown>;
}

export interface EventLogRow {
  id: string;
  // The workflow's deterministic event id, as `EventLogCreateInput.eventId`;
  // null for an api-side event. A park's identity (`LastPark.eventId`).
  // Optional so hand-built rows stay valid.
  eventId?: string | null;
  eventType: WorkflowEventType;
  // `''` for a row stored with no change request — what every reader has
  // always been handed. The reads are all by change request, so they never
  // return one; the shape stays as it was for the rows they do return.
  changeRequestId: string;
  correlationId: string;
  occurredAt: Date;
  entityType: EventLogEntityType;
  entityId: string | null;
  eventData: Record<string, unknown>;
  createdAt: Date;
}
