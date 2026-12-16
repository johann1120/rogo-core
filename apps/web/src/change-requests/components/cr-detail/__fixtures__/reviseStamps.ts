// A one-reviewer design gate that went round twice under `review-and-ship.recheckScope: failed`
// (obligation-list-review-and-scoped-revision 3.2-3.4, 4.3), for the carried-word specs. Cycle 1:
// the design answered both obligations; L3 disputed `#10` and confirmed `std.naming#1` with a
// reason. Cycle 2: the revise, handed the round's failed list, changed its answer to `#10`,
// carried `std.naming#1` unchanged, edited `narrative rollback` inside the bound and
// `component P2` outside it (with a reason, re-owing `std.naming#1`); L3 confirmed `#10` again
// and carried its confirm of `std.naming#1` from round 1.

import {
  definition,
  gateStep,
  record,
  snapshot,
} from '../../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import { L3, LEDGER, OBLIGATION, PRODUCER } from './gateCycle';

export const GATE_ID = 'step-design-gate';
export const NAMING = 'std.naming#1';
export const NAMING_REASON = 'greeting.ts is kebab-case.';
export const DISPUTE_REASON = 'A compose service is added.';
export const FAILED_ID = `reviewer:${PRODUCER}:${OBLIGATION}`;
export const IN_BOUND_PART = 'narrative rollback';
export const IN_BOUND_REASON = 'The rollback no longer adds a service.';
export const OUTSIDE_PART = 'component P2';
export const OUTSIDE_REASON = 'P2 owned the compose file the fix removes.';

const cycle = (n: number) => ({ parameters: { cycle: n } });

function answers(locatorOfTen: string) {
  return [
    {
      documentId: 'check.harness-change',
      status: 'holds',
      items: [{ n: 10, status: 'holds', locator: locatorOfTen }],
    },
    {
      documentId: 'std.naming',
      status: 'holds',
      items: [{ n: 1, status: 'holds', locator: 'src/greeting.ts' }],
    },
  ];
}

function review(verdict: 'approve' | 'revise', extra: Record<string, unknown>) {
  return {
    shape: 'structured',
    contractId: 'design_review@1',
    payload: { verdict, revisionId: 1, comments: [], conditions: [], mustAnswer: [] },
    decision: verdict === 'approve' ? 'approved' : 'rejected',
    attestedLedgers: { [PRODUCER]: LEDGER.digest },
    ...extra,
  };
}

function row(obligationId: string, assessment: 'confirmed' | 'disputed', reason: string) {
  return {
    documentId: obligationId.split('#')[0],
    obligationId,
    activityType: PRODUCER,
    assessment,
    reason,
  };
}

export const failedEntry = {
  source: 'reviewer',
  reviewer: L3,
  producer: PRODUCER,
  obligationId: OBLIGATION,
  ledgerDigest: LEDGER.digest,
  deliveryRecordId: 'rec-design-1',
  reason: DISPUTE_REASON,
  toHold: null,
  anchor: 'docker-compose.yml',
  findingId: null,
} as const;

export const designOne = record({
  id: 'rec-design-1',
  activityType: PRODUCER,
  outputData: {
    shape: 'structured',
    payload: { documentConformance: answers('docker-compose.yml:3 — svc: harness') },
    documentConformance: answers('docker-compose.yml:3 — svc: harness'),
    obligationLedger: LEDGER,
  },
});

export const l3One = record({
  id: 'rec-l3-1',
  activityType: L3,
  inputData: cycle(1),
  outputData: review('revise', {
    upstreamConformance: [
      row(OBLIGATION, 'disputed', DISPUTE_REASON),
      row(NAMING, 'confirmed', NAMING_REASON),
    ],
    failedList: [failedEntry],
  }),
});

export const designTwo = record({
  id: 'rec-design-2',
  activityType: PRODUCER,
  inputData: { ...cycle(2), failedList: [failedEntry] },
  outputData: {
    shape: 'structured',
    payload: {
      documentConformance: answers('harnesses/dsh/launch-profile.ts:4 — launch: acp'),
      fixes: [
        { part: IN_BOUND_PART, entries: [FAILED_ID], reason: IN_BOUND_REASON },
        { part: OUTSIDE_PART, entries: [FAILED_ID], reason: OUTSIDE_REASON },
      ],
    },
    documentConformance: answers('harnesses/dsh/launch-profile.ts:4 — launch: acp'),
    obligationLedger: LEDGER,
    carriedAnswers: { from: 'rec-design-1', obligations: [NAMING] },
    outOfBounds: [
      { part: OUTSIDE_PART, entries: [FAILED_ID], reason: OUTSIDE_REASON, reowes: [NAMING] },
    ],
  },
});

export const l3Two = record({
  id: 'rec-l3-2',
  activityType: L3,
  inputData: cycle(2),
  outputData: review('approve', {
    upstreamConformance: [row(OBLIGATION, 'confirmed', 'The service is gone.')],
    failedList: [],
    carriedConfirms: [
      { producer: PRODUCER, obligationId: NAMING, fromRecordId: 'rec-l3-1', round: 1 },
    ],
  }),
});

export const RECORDS: readonly ActivityRecordRow[] = [designOne, l3One, designTwo, l3Two];

/** The CR with the one-reviewer design gate's two cycles. */
export function reviseSnapshot(records: readonly ActivityRecordRow[] = RECORDS): CrSnapshot {
  return snapshot({
    workflowDefinition: definition([
      gateStep({
        id: GATE_ID,
        config: {
          producerActivityType: PRODUCER,
          validatorActivityTypes: [L3],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          label: 'Design gate',
        },
      }),
    ]),
    crActivityRecords: [...records],
    activities: [
      { activityType: PRODUCER, displayName: 'Solution Architect' },
      { activityType: L3, displayName: 'Design Review L3' },
    ],
  });
}

/** A record with the revise's and the re-check's stamps taken off — as stored before them. */
export function unstamped(r: ActivityRecordRow): ActivityRecordRow {
  const output = new Map(Object.entries(r.outputData ?? {}));
  for (const key of ['carriedConfirms', 'carriedAnswers', 'outOfBounds']) output.delete(key);
  const payload = output.get('payload');
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    output.set(
      'payload',
      Object.fromEntries(Object.entries(payload).filter(([key]) => key !== 'fixes')),
    );
  }
  return { ...r, outputData: Object.fromEntries(output) };
}
