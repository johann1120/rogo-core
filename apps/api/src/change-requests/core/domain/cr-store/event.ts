// The durable event a CR store write appends (_plans/one-cr-store.md, 3.4), in the same transaction
// as the document — for the Postgres adapter and the fake alike. Its id names the change request and
// the version the write made, so a retried transaction appends it once. The bare `cr.changed` page
// signal stays transient (`_rogo/architecture/storage-layer.md`); this is the record.

import { type CrStatePark, type CrView, crStateParkSchema } from '@rogo/api-schemas';

import { projectionEvent } from '../../state/projection.js';
import { statusOf } from '../../state/status.js';
import type { WorkflowEvent } from '../workflow.js';

import type { CrChange } from './changes.js';

export function crStoreEventId(crId: string, version: number): string {
  return `cr-store:${crId}:v${String(version)}`;
}

export function crStoreEvent(input: {
  readonly crId: string;
  readonly change: CrChange;
  readonly version: number;
  readonly generation: number;
  readonly opId: string;
  readonly at: string;
}): WorkflowEvent {
  return {
    type: 'cr.fact.changed',
    eventId: crStoreEventId(input.crId, input.version),
    correlationId: input.opId,
    changeRequestId: input.crId,
    occurredAt: input.at,
    data: {
      change: input.change.kind,
      version: input.version,
      generation: input.generation,
      opId: input.opId,
    },
  };
}

// The durable event of one change applied to a document (`prior` → `next`): a progress change's is
// the state projection's `cr.state.changed` as it always was — its id
// (`cr:<crId>:generation:<g>:seq:<s>`), statuses, applied inputs, park and position — so the event
// log keeps its meaning (8.2); a stranded reset's draft and every other change append
// `cr.fact.changed`. Its park names the attempts it parked on as it always did: read from their
// placement by the adapter in the same transaction (`parkRecordIds`, 8.4), never stored.
export function crChangeEvent(input: {
  readonly crId: string;
  readonly change: CrChange;
  readonly version: number;
  readonly generation: number;
  readonly opId: string;
  readonly at: string;
  readonly prior: CrView;
  readonly next: CrView;
  readonly parkRecordIds?: readonly string[];
}): WorkflowEvent {
  const { change } = input;
  const progress = input.next.progress?.state;
  if (
    progress !== undefined &&
    (change.kind === 'progressAdvanced' ||
      (change.kind === 'progressWritten' && change.mode !== 'reset'))
  ) {
    const prior = input.prior.progress?.state;
    // In the order the park always had its keys (its schema's).
    const park: CrStatePark | null =
      progress.park === null
        ? null
        : crStateParkSchema.parse({
            ...progress.park,
            recordIds: [...(input.parkRecordIds ?? [])],
          });
    const next = { ...progress, park };
    return projectionEvent(
      next,
      prior === undefined ? statusOf(next) : statusOf(prior),
      statusOf(next),
      change.at,
      change.correlationId,
      change.reason,
      prior,
    );
  }
  return crStoreEvent(input);
}

// Whether the change writes the progress the index columns and the change request's own columns
// follow (status, what it waits on, its pr url, its start, end and pause): every progress change
// but a stranded reset's draft, which its reset writes itself.
export function movesProgressIndex(change: CrChange): boolean {
  return (
    change.kind === 'progressAdvanced' ||
    (change.kind === 'progressWritten' && change.mode !== 'reset')
  );
}
