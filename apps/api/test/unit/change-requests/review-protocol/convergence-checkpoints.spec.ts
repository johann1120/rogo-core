// The convergence question's two checkpoints (verified-review-cycle 8.2): the per-part diff ending
// at the delivery the round that did not converge judged, read the way the change request page
// reads every round, bounded — or why it could not be read.

import { describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type { ReviewProtocolAdapter } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  CONVERGENCE_CHECKPOINTS_MAX_CHARS,
  convergenceCheckpoints,
} from '../../../../src/change-requests/core/review-protocol/convergence-checkpoints.js';
import type { ProtocolContract } from '../../../../src/change-requests/core/review-protocol/deliveries.js';

const DOER = 'solution_architect';
const L2 = 'design_review_l2';
const OPENING = 'default-cr-2--solution_architect/cycle-1';
const GATE = 'default-cr-3';

const doerAdapter = {
  side: 'doer',
  whatChanged: () => [],
  partsOf: (payload: Record<string, unknown>) => Object.keys(payload),
  partValue: (payload: Record<string, unknown>, part: string) =>
    Object.getOwnPropertyDescriptor(payload, part)?.value as unknown,
} as unknown as ReviewProtocolAdapter<unknown, unknown>;

const reviewerAdapter = {
  side: 'reviewer',
  findingsOf: () => [],
  attestationsOf: () => [],
} as unknown as ReviewProtocolAdapter<unknown, unknown>;

function lookup(contractId: string): ProtocolContract<ReviewProtocolAdapter<unknown, unknown>> {
  return {
    readPayload: (payload) => payload,
    reviewProtocol: contractId === 'doer@1' ? doerAdapter : reviewerAdapter,
  };
}

let at = Date.parse('2026-11-04T10:00:00.000Z');

function record(
  id: string,
  activityType: string,
  stepKey: string,
  outputData: Record<string, unknown>,
): ActivityRecordRow {
  at += 60_000;
  return {
    id,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey },
    outputData,
    errorMessage: null,
    correlationId: null,
    runId: null,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

function design(id: string, payload: Record<string, unknown>, cycle: number) {
  const stepKey = cycle === 1 ? OPENING : `${GATE}--${DOER}/cycle-${String(cycle)}`;
  return record(id, DOER, stepKey, { contractId: 'doer@1', payload });
}

function review(id: string, cycle: number) {
  return record(id, L2, `${GATE}--${L2}/cycle-${String(cycle)}`, {
    contractId: 'review@1',
    decision: 'rejected',
    payload: {},
  });
}

// Twenty parts of 3,000 characters each.
function big(n: number): Record<string, unknown> {
  return Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [`part${String(i)}`, String(n).repeat(3000)]),
  );
}

function ports(records: readonly ActivityRecordRow[]) {
  return {
    changeRequests: { readDefinition: () => Promise.resolve(null) },
    activityRecords: { listForChangeRequest: () => Promise.resolve([...records]) },
    lookup,
  };
}

describe('convergenceCheckpoints', () => {
  it('renders the diff from the checkpoint before to the one the round judged, before and after', async () => {
    const result = await convergenceCheckpoints(
      { changeRequestId: 'cr-1', recordId: 'd2' },
      ports([
        design('d1', { summary: 'One table.', risks: 'None.' }, 1),
        review('r1', 1),
        design('d2', { summary: 'One table.', risks: 'Retry twice.', rollout: 'Flag.' }, 2),
        review('r2', 2),
      ]),
    );
    if (!('text' in result)) throw new Error(result.unavailable);
    expect(result.text).toContain('Checkpoint 1 (`d1`) → checkpoint 2 (`d2`)');
    expect(result.text).toContain('1 part(s) changed, 1 added, 0 removed, 1 unchanged');
    expect(result.text).toContain('### `risks` (changed)\nBefore:\n```\nNone.\n```\nAfter:');
    expect(result.text).toContain('Retry twice.');
    expect(result.text).toContain('### `rollout` (added)');
  });

  it('stays inside its bound, naming the parts it leaves out', async () => {
    const result = await convergenceCheckpoints(
      { changeRequestId: 'cr-1', recordId: 'd2' },
      ports([design('d1', big(1), 1), review('r1', 1), design('d2', big(2), 2), review('r2', 2)]),
    );
    if (!('text' in result)) throw new Error(result.unavailable);
    expect(result.text.length).toBeLessThanOrEqual(CONVERGENCE_CHECKPOINTS_MAX_CHARS + 200);
    expect(result.text).toMatch(/more part\(s\) not shown/);
  });

  it('says why when the delivery is no checkpoint, or the first one', async () => {
    const records = [design('d1', { summary: 'x' }, 1), review('r1', 1)];
    expect(
      await convergenceCheckpoints(
        { changeRequestId: 'cr-1', recordId: 'missing' },
        ports(records),
      ),
    ).toEqual({ unavailable: expect.stringContaining('is no checkpoint') as unknown });
    expect(
      await convergenceCheckpoints({ changeRequestId: 'cr-1', recordId: 'd1' }, ports(records)),
    ).toEqual({ unavailable: expect.stringContaining('first checkpoint') as unknown });
  });
});
