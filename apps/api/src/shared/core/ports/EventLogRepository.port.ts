import type { WorkflowEventType } from '../../../change-requests/core/domain/workflow.js';
import type { EventLogCreateInput, EventLogRow } from '../domain/event-log.js';
import type { LoggedEvent } from './EventLog.port.js';

export interface IEventLogRepository {
  create(input: EventLogCreateInput): Promise<void>;
  // The CR's events at or after `since`, oldest first, at most `limit`. `types`, when given, keeps
  // only those event types — applied in the query, before `limit` cuts the page.
  findByCrSince(
    crId: string,
    since: Date,
    limit: number,
    types?: readonly string[],
  ): Promise<EventLogRow[]>;
  // One event of one CR by its row id (`EventLogRow.id`); null when there is none, or it belongs
  // to another CR (_plans/failure-logging-and-diagnosis.md, 6.5).
  findOneForCr(crId: string, id: string): Promise<EventLogRow | null>;
  // One event type for one CR, oldest first — what the snapshot reads for
  // gate exhaustions, instead of the CR's whole log filtered in JS.
  findByCrAndType(crId: string, type: WorkflowEventType, limit: number): Promise<EventLogRow[]>;
  // Full history for run-record capture, with nullable historical metadata preserved.
  allForCr(crId: string): Promise<LoggedEvent[]>;
  // Cross-CR history for hook redelivery; includes platform streams when no CR is named.
  since(input: {
    types: readonly string[];
    since: Date;
    changeRequestId?: string;
    limit: number;
  }): Promise<LoggedEvent[]>;
  // The newest `n` events of these types for EACH of these CRs, in one read
  // whatever their count — what the in-flight view reads for every CR's last
  // park (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a). Grouped
  // by CR, newest first within each; a CR with none is simply absent.
  latestOfType(crIds: string[], types: WorkflowEventType[], n: number): Promise<EventLogRow[]>;
}

let _impl: IEventLogRepository | undefined;

export function registerEventLogRepository(impl: IEventLogRepository): void {
  _impl = impl;
}

export function getEventLogRepository(): IEventLogRepository {
  if (!_impl) {
    throw new Error('IEventLogRepository not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetEventLogRepository(): void {
  _impl = undefined;
}
