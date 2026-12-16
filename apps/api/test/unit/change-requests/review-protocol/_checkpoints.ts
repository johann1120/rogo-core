// Builders for the checkpoint specs (verified-review-cycle 5.1, 5.8): a detailed design's
// deliveries, as the gate's delivery reader reads them.

import type { Claim } from '@rogo/api-schemas';

import { detailedDesignProtocol } from '../../../../src/change-requests/core/activities/detailed-design/review-protocol.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import type {
  AdaptedDelivery,
  ReviewProtocolAdapter,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';

export const SUBJECT = 'src/trace/recordAgentTrace.ts';

export const K1: Claim = {
  id: 'k1',
  kind: 'order',
  statement: '`recordRequests` runs before `recordTurns`.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: ['recordRequests', 'recordTurns'],
};
export const K2: Claim = {
  ...K1,
  id: 'k2',
  statement: '`recordTurns` runs before `recordCost`.',
  expected: ['recordTurns', 'recordCost'],
};
// K2 as the revise restates it: the order the verifier refuted, the other way round.
export const K2_FIXED: Claim = {
  ...K2,
  statement: '`recordCost` runs before `recordTurns`.',
  expected: ['recordCost', 'recordTurns'],
};

export function detail(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    summary: ['Record the trace in order.'],
    narrative: '### Side effects\nNone.\n\n### Observability\nOne log line.\n',
    files: [{ path: 'src/a.ts', change: 'modify' }],
    claims: [K1, K2],
    verification: ['A spec reads the order.'],
    ...over,
  };
}

let at = Date.parse('2026-11-04T10:00:00.000Z');

export function row(
  id: string,
  activityType: string,
  outputData: Record<string, unknown> | null = null,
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
    inputData: {},
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

const DOER = { activityType: 'detailed_design', memberKey: null };

export function doerDelivery(
  id: string,
  payload: Record<string, unknown>,
  outputData: Record<string, unknown> = {},
  adapter: ReviewProtocolAdapter<unknown, unknown> = detailedDesignProtocol,
): AdaptedDelivery {
  return {
    record: row(id, 'detailed_design', { contractId: 'detailed_design@1', payload, ...outputData }),
    contract: { readPayload: (raw) => raw, reviewProtocol: adapter },
    payload,
    entry: { side: 'doer', author: DOER },
    members: [],
  };
}
