// Historical park analytics over immutable `cr.blocked` events. Current parks come from
// CrStateReader through core/state/view.ts. The CR page's snapshot (the Override action), the invariants
// and PipelineView (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a)
// all read a park here, so the page and the Dashboard cannot disagree about
// what parked a change request or what clears it.
//
// Pure: callers hand in the events.

import type { EventLogRow } from '../../../shared/core/domain/event-log.js';
import { type PhaseCloserBlock, readPhaseCloserBlock } from './phase-closer-block.js';

// How a session cap's park reason starts. The workflow writes it as
// `session capped (<why>)` (`sessionCapResult`, infrastructure/temporal/workflows/
// cr-workflow.ts); a unit test runs that and checks it still starts with this,
// so a change to the wording fails a test instead of the rule reading it.
export const SESSION_CAPPED_REASON = 'session capped';

// The reason a park's Resume moves the CR out of `blocked` with: the
// workflow's `park` writes it on the `cr.state.changed` that ends the park
// (infrastructure/temporal/workflows/pause-cancel.ts); a redo, an override, a
// pause or a cancel ends it with another. A unit test runs `park` and checks
// the wording, so a change fails a test instead of the outcome label reading
// it (_plans/jev/jev-pilots-implementation.md 4.3).
export const RESUME_FROM_BLOCK_REASON = 'resume from block';

export interface ParkedGateView {
  closer?: PhaseCloserBlock;
  stepIndex: number;
  phaseId: string | null;
  producer: string;
  // Why it parked — the `cr.blocked` reason.
  reason: string | null;
}

// The kind of the block the CR is in, from its last `cr.blocked` event: a
// human park has tickets, an error park has none. Events in chronological
// order, as the invariants take them.
export function lastBlockKind(
  events: readonly { type: string; data: Record<string, unknown> }[],
): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events.at(i);
    if (e?.type === 'cr.blocked') {
      const kind = e.data['blockKind'];
      return typeof kind === 'string' ? kind : null;
    }
  }
  return null;
}

export interface LastPark {
  // The park's identity: its `cr.blocked` event's workflow event id
  // (`<workflowId>:<seq>`), what a park's decision is asked about
  // (_plans/jev/jev-pilots-implementation.md 4.2). Null on a row archived
  // without one.
  eventId: string | null;
  at: Date;
  blockKind: string | null;
  reason: string | null;
  stepIndex: number | null;
  // The activity it parked, when the step is one (a gate's park names none).
  activityType: string | null;
  // The phase it parked in: the gate's, else the envelope's; null at CR level.
  phaseId: string | null;
  // The review gate it parked, when it parked one.
  gate: { phaseId: string | null; producer: string; closer?: PhaseCloserBlock } | null;
  // The gate ran out of cycles: the event right before the park (of
  // `cr.blocked` and `cr.gate.max_cycles`) is that gate's `cr.gate.max_cycles`
  // with `passed: false`. An exhausted gate publishes it and parks right after
  // (`finishExhaustedGate`); a crash or a session cap on a gate step parks with
  // the gate named and no such event, and Resume, not Override, clears it.
  ranOutOfCycles: boolean;
  // Present when the step parked because its run was interrupted (a worker shutdown, a lost
  // heartbeat), not because it failed (_plans/mvp-rework/01-session-resume.md, Decision 7): the
  // Dispatcher resumes such a park, and park triage leaves it alone.
  cause?: 'interrupted';
}

// The CR's last park, from its `cr.blocked` and `cr.gate.max_cycles` events
// (any number, any order). Null when it never parked.
export function lastParkFromEvents(changeRequestId: string, rows: EventLogRow[]): LastPark | null {
  const ordered = newestFirst(
    rows.filter((row) => row.eventType === 'cr.blocked' || row.eventType === 'cr.gate.max_cycles'),
  );
  const index = ordered.findIndex((row) => row.eventType === 'cr.blocked');
  const park = ordered.at(index);
  if (index === -1 || park === undefined) return null;
  const gate = gateOf(park.eventData);
  const before = ordered.at(index + 1);
  const stepIndex = park.eventData['stepIndex'];
  const blockKind = park.eventData['blockKind'];
  const activityType = park.eventData['activityType'];
  const interrupted = park.eventData['cause'] === 'interrupted';
  return {
    eventId: park.eventId ?? null,
    at: park.occurredAt,
    blockKind: typeof blockKind === 'string' ? blockKind : null,
    reason: reasonOf(park),
    stepIndex: typeof stepIndex === 'number' ? stepIndex : null,
    activityType: typeof activityType === 'string' ? activityType : null,
    phaseId: gate === null ? phaseOfEnvelope(changeRequestId, park) : gate.phaseId,
    gate,
    ranOutOfCycles:
      park.eventData['ranOutOfCycles'] === true ||
      (gate !== null &&
        before?.eventType === 'cr.gate.max_cycles' &&
        before.eventData['passed'] === false &&
        before.eventData['producer'] === gate.producer &&
        phaseOfEnvelope(changeRequestId, before) === gate.phaseId),
    ...(interrupted && { cause: 'interrupted' as const }),
  };
}

function newestFirst(rows: EventLogRow[]): EventLogRow[] {
  return rows.toSorted((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
}

function gateOf(
  data: Record<string, unknown> | undefined,
): { phaseId: string | null; producer: string; closer?: PhaseCloserBlock } | null {
  const gate = data?.['gate'];
  if (gate === null || typeof gate !== 'object') return null;
  const g = gate as Record<string, unknown>;
  if (typeof g['producer'] !== 'string') return null;
  const closer = readPhaseCloserBlock(g['closer']);
  return {
    ...(closer !== null && { closer }),
    phaseId: typeof g['phaseId'] === 'string' ? g['phaseId'] : null,
    producer: g['producer'],
  };
}

function reasonOf(row: EventLogRow): string | null {
  const reason = row.eventData['reason'];
  return typeof reason === 'string' ? reason : null;
}

// The archiver has no phase column: it keeps a phase event's phaseId as
// `entityId`, falling back to the CR id (`gateExhaustionsFromEvents`).
function phaseOfEnvelope(changeRequestId: string, row: EventLogRow): string | null {
  return row.entityId !== null && row.entityId !== changeRequestId ? row.entityId : null;
}
