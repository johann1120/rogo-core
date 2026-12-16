// The gate's deliveries and rounds (obligation-list-review 3.7): the reader the review threads were
// folded from, kept when they went (5.4). Which records count as the gate's deliveries, in what
// order, and the round each belongs to.

import { describe, expect, it } from 'vitest';

import type {
  DeliveryReader,
  GateRecord,
  ProtocolContractLookup,
} from '../../../../src/change-requests/core/review-protocol/deliveries.js';
import {
  gateDeliveriesOf,
  nextRound,
  protocolPositionOf,
  roundsOf,
} from '../../../../src/change-requests/core/review-protocol/deliveries.js';

import { doer, must, reviewer } from './_entries.js';

const L2 = 'design_review_l2';
const OPS = 'design_review_ops';
const ARCHITECT = 'solution_architect';

describe('roundsOf / nextRound', () => {
  it('a doer delivery opens a round; verdicts belong to it', () => {
    const entries = [doer(), reviewer(L2), reviewer(OPS), doer(), reviewer(L2)];
    expect(roundsOf(entries)).toEqual([1, 1, 1, 2, 2]);
    expect(nextRound(entries, 'doer')).toBe(3);
    expect(nextRound(entries, 'reviewer')).toBe(2);
    expect(nextRound([], 'reviewer')).toBe(1);
  });
});

describe('gateDeliveriesOf', () => {
  const DOER: DeliveryReader = { side: 'doer' };
  const REVIEWER: DeliveryReader = {
    side: 'reviewer',
    findingsOf: () => [],
    attestationsOf: (payload) => (payload as { rows: [] }).rows,
  };
  const lookup: ProtocolContractLookup = (contractId) => {
    if (contractId === 'doer@1') return { readPayload: (p) => p, reviewProtocol: DOER };
    if (contractId === 'review@1') return { readPayload: (p) => p, reviewProtocol: REVIEWER };
    return null;
  };
  const position = must(
    protocolPositionOf('default-cr-3--solution_architect/cycle-2', ARCHITECT) ?? undefined,
  );

  let minute = 0;
  function record(
    id: string,
    activityType: string,
    stepKey: string,
    contractId: string,
    over: Partial<GateRecord> & { parameters?: Record<string, unknown> } = {},
  ): GateRecord {
    minute += 1;
    const { parameters, ...rest } = over;
    return {
      id,
      activityType,
      status: 'success',
      inputData: { stepKey, ...(parameters !== undefined && { parameters }) },
      outputData: { contractId, payload: { rows: [] } },
      completedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0)),
      ...rest,
    };
  }

  it('reads the gate in the order its records finished, leaving out what does not count', () => {
    const opening = record('r1', ARCHITECT, 'default-cr-2--solution_architect/cycle-1', 'doer@1');
    const provisional = record('r2', L2, 'default-cr-3--design_review_l2/cycle-1', 'review@1');
    const rerun = record('r3', L2, 'default-cr-3--design_review_l2/cycle-1', 'review@1', {
      parameters: { supersedesRecordId: 'r2' },
    });
    const failed = record('r4', OPS, 'default-cr-3--design_review_ops/cycle-1', 'review@1', {
      status: 'failed',
    });
    const unknown = record('r5', OPS, 'default-cr-3--design_review_ops/cycle-1', 'nope@1');
    const elsewhere = record('r6', 'developer', 'default-cr-9--developer/cycle-1', 'doer@1');
    const judged = record('r7', ARCHITECT, 'default-cr-3--solution_architect/cycle-2', 'doer@1');
    // Out of order on purpose: the reader sorts by when each finished.
    const deliveries = gateDeliveriesOf(
      [rerun, judged, elsewhere, unknown, failed, provisional, opening],
      position,
      lookup,
      'r7',
    );
    expect(deliveries.map((d) => d.record.id)).toEqual(['r1', 'r3']);
    expect(deliveries.map((d) => d.entry.side)).toEqual(['doer', 'reviewer']);
    expect(deliveries.map((d) => d.entry.author)).toEqual([
      { activityType: ARCHITECT, memberKey: null },
      { activityType: L2, memberKey: null },
    ]);
    expect(deliveries.every((d) => d.members.length === 0)).toBe(true);
  });
});
