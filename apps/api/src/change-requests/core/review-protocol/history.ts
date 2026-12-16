// The gate's history, as one run of the protocol sees it (design-review-convergence 8.1): the
// deliveries of the gate this run sits in — read by `deliveries.ts`, the doer's opening delivery,
// then each round's verdicts and revisions — and the round the run belongs to. PURE: the records
// and the contract lookup are handed in.
//
// The review threads this used to fold the history into went with the failed list
// (obligation-list-review-and-scoped-revision 5.4): what failed reaches the next doer as the failed
// list, and a past CR's threads are read from the reviewer records the backfill moved them onto
// (`activity_records.review_threads`, `domain/legacy-review-threads.ts`; the run record reads them,
// _plans/activity-data-model.md 5.2), never re-folded.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { parsePhaseStepId } from '../deliverables/layout.js';
import { deliveredIdentityOf, readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { GatePosition } from '../gate-history/gate.js';

import type {
  AdaptedDelivery,
  ReviewedDelivery,
  ReviewProtocolAdapter,
  ReviewProtocolGateContext,
} from './adapter.js';
import { owedClosedRowsOf } from './closed-rows.js';
import type { GateRecord, ProtocolContractLookup, ProtocolEntry } from './deliveries.js';
import {
  adaptedDeliveryOf,
  doerDeliveriesOf,
  gateDeliveriesOf,
  nextRound,
  protocolPositionOf,
  runRefOf,
} from './deliveries.js';
import { escapeBasisOf } from './escape-rule.js';

// What one run of the protocol sees: where it sits, and the history before it.
export interface ProtocolRunState {
  position: GatePosition | null;
  entries: ProtocolEntry[];
  // The same history with what each entry was read from, entry for entry.
  deliveries: AdaptedDelivery[];
  // What a doer's revise reads its base from (`reviseBaseOf`, the engine and the context gatherer
  // alike): the gate's deliveries — and, for a doer at a change-request-scope gate whose
  // deliveries hold none of its own (the final review's developer, round 1 —
  // final-review-sends-fixes-to-developer 2.2), every accepted delivery of its type on the change
  // request, any phase, in finish order (`doerDeliveriesOf`). Once the gate holds its own, the
  // gate's. Never part of the gate's history: rounds and briefs read `deliveries`.
  reviseDeliveries: AdaptedDelivery[];
  gate: ReviewProtocolGateContext;
}

export interface ProtocolRunInput {
  // Explicit on CR paths; undefined is reserved for standalone pure callers.
  definition?: DefinitionSnapshot | null;
  changeRequestId: string;
  stepKey: string;
  activityType: string;
  activityRecordId: string | null;
  side: 'doer' | 'reviewer';
  submittedBy: 'agent' | 'person';
  // Null when the history could not be read: the run then sees none.
  records: readonly GateRecord[] | null;
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>;
  // A reviewer's: the delivery it was told it reviews, by record id (`ExecuteActivityInput.reviewed`,
  // plan-review-on-the-shared-doer-reviewer-base 3.1) — what its `reviewed` is, over the gate's
  // latest delivery. Absent: the gate's latest (a run told nothing, an unpatched history).
  reviewedRecordId?: string;
}

/** The protocol's view of one run. */
export function protocolRunState(input: ProtocolRunInput): ProtocolRunState {
  const run = runRefOf(input.stepKey, input.activityType);
  const position = protocolPositionOf(input.stepKey, input.activityType, input.definition);
  if (position === null || input.records === null) {
    return {
      position,
      entries: [],
      deliveries: [],
      reviseDeliveries: [],
      gate: { submittedBy: input.submittedBy, run, round: 1 },
    };
  }
  const deliveries = gateDeliveriesOf(
    input.records,
    position,
    input.lookup,
    input.activityRecordId,
  );
  const entries = deliveries.map((delivery) => delivery.entry);
  const told =
    input.reviewedRecordId === undefined
      ? undefined
      : { recordId: input.reviewedRecordId, records: input.records, lookup: input.lookup };
  const reviewed =
    input.side === 'reviewer' ? reviewedDeliveryOf(deliveries, position, told) : null;
  const round = nextRound(entries, input.side);
  // A reviewer's rows owed on the findings of its last verdict (verified-review-cycle 5.5).
  const owedRows = input.side === 'reviewer' ? owedClosedRowsOf(deliveries, run, round) : null;
  // Where a new blocking finding is an escape (verified-review-cycle 5.7).
  const escapeBasis = input.side === 'reviewer' ? escapeBasisOf(deliveries, run, round) : null;
  return {
    position,
    entries,
    deliveries,
    reviseDeliveries: reviseDeliveriesOf(input, input.records, position, deliveries),
    gate: {
      submittedBy: input.submittedBy,
      run,
      round,
      ...(reviewed !== null && { reviewed }),
      ...(owedRows !== null && { owedRows }),
      ...(escapeBasis !== null && { escapeBasis }),
    },
  };
}

// The doer delivery a reviewer reviews (verified-review-cycle 5.2): the gate's latest delivery of
// its producer, read through that delivery's own contract's doer adapter — or, told one by id
// (`told`, plan-review-on-the-shared-doer-reviewer-base 4.3), that record, read the same way, when
// it reads as a doer's delivery (else the gate's latest, as before). Null when the gate holds none
// — the final review's first round, whose developer delivered at the phase gates — and was told
// none. It carries what the delivery delivered (`delivered`: its digest, its tree and the
// exclusion set it was taken with), which the verdict names and the gate compares.
export function reviewedDeliveryOf(
  deliveries: readonly AdaptedDelivery[],
  position: GatePosition,
  told?: {
    readonly recordId: string;
    readonly records: readonly GateRecord[];
    readonly lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>;
  },
): ReviewedDelivery | null {
  const delivery =
    toldDeliveryOf(deliveries, told) ??
    deliveries.findLast(
      (candidate) =>
        candidate.entry.side === 'doer' && candidate.record.activityType === position.producer,
    );
  const adapter = delivery?.contract.reviewProtocol;
  if (delivery === undefined || adapter?.side !== 'doer') return null;
  const documents = documentsOf(delivery.record.outputData);
  return {
    recordId: delivery.record.id,
    activityType: delivery.record.activityType,
    payload: delivery.payload,
    adapter,
    ...(documents.length > 0 && { documents }),
    ...(delivery.record.outputData !== null && {
      delivered: deliveredIdentityOf(delivery.record.outputData),
    }),
  };
}

// The told record as a doer's delivery: the gate's own reading of it, else its own record read
// through its contract. Undefined when it was told none, or the record does not read as a doer's.
function toldDeliveryOf(
  deliveries: readonly AdaptedDelivery[],
  told: Parameters<typeof reviewedDeliveryOf>[2],
): AdaptedDelivery | undefined {
  if (told === undefined) return undefined;
  const inGate = deliveries.find((candidate) => candidate.record.id === told.recordId);
  const record = told.records.find((candidate) => candidate.id === told.recordId);
  const delivery = inGate ?? (record === undefined ? null : adaptedDeliveryOf(record, told.lookup));
  return delivery?.entry.side === 'doer' && delivery.record.status === 'success'
    ? delivery
    : undefined;
}

// The repo paths a delivery's output says it rendered (`delivered.documents`), each once.
function documentsOf(outputData: Readonly<Record<string, unknown>> | null): string[] {
  if (outputData === null) return [];
  const raw = readDoerDelivery(outputData).delivered.documents;
  const paths = raw.flatMap((entry: unknown) => {
    if (typeof entry !== 'string' || entry.trim() === '') return [];
    return [normalizeRepoPath(entry) ?? entry.trim()];
  });
  return [...new Set(paths)];
}

// The deliveries a doer's revise base is read from (`ProtocolRunState.reviseDeliveries`).
function reviseDeliveriesOf(
  input: Pick<ProtocolRunInput, 'activityType' | 'activityRecordId' | 'side' | 'lookup'>,
  records: readonly GateRecord[],
  position: GatePosition,
  deliveries: AdaptedDelivery[],
): AdaptedDelivery[] {
  if (input.side !== 'doer' || parsePhaseStepId(position.gateStepId) !== null) return deliveries;
  const own = deliveries.some(
    (delivery) =>
      delivery.entry.side === 'doer' && delivery.record.activityType === input.activityType,
  );
  if (own) return deliveries;
  return doerDeliveriesOf(records, input.activityType, input.lookup, input.activityRecordId);
}
