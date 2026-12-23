// verified-review-cycle 5.9 — the checkpoints the change request snapshot serves per gate step:
// each doer delivery of a cycling gate with its diff from the one before (parts added, changed and
// removed, before and after), what its round's reviewers raised on it by concern key, and where
// each concern of the round before stands — the reviewer's 5.5 row when it gave one, else derived
// (raised again → not closed; not raised by a round that attested it → closed; neither →
// unchecked; no review yet → pending).

import { describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  CHECKPOINT_PART_TEXT_MAX,
  gateCheckpointsOf,
  reviewerClosedRowsOf,
} from '../../../src/change-requests/core/domain/snapshot-checkpoints.js';
import type { ReviewProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { concernKey } from '../../../src/change-requests/core/review-protocol/concern-key.js';
import type {
  ProtocolContract,
  ProtocolFinding,
} from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';

const DOER = 'solution_architect';
const L2 = 'design_review_l2';
const OPENING = 'default-cr-2--solution_architect/cycle-1';
const GATE = 'default-cr-3';

// A doer whose parts are its payload's keys; a reviewer whose findings and rows are its payload's.
const doerAdapter = {
  side: 'doer',
  whatChanged: () => [],
  partsOf: (payload: Record<string, unknown>) => Object.keys(payload),
  partValue: (payload: Record<string, unknown>, part: string) =>
    Object.getOwnPropertyDescriptor(payload, part)?.value as unknown,
} as unknown as ReviewProtocolAdapter<unknown, unknown>;

const reviewerAdapter = {
  side: 'reviewer',
  findingsOf: (payload: { findings?: ProtocolFinding[] }) => payload.findings ?? [],
  attestationsOf: (payload: { attestations?: unknown[] }) => payload.attestations ?? [],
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
  runId: string | null = 'run-1',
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
    runId,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

function design(id: string, payload: Record<string, unknown>, cycle = 1, runId = 'run-1') {
  const stepKey = cycle === 1 ? OPENING : `${GATE}--${DOER}/cycle-${String(cycle)}`;
  return record(id, DOER, stepKey, { contractId: 'doer@1', payload }, runId);
}

function dispute(obligationId: string, target: string): FailedEntry {
  return {
    source: 'reviewer',
    reviewer: L2,
    producer: DOER,
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: null,
    reason: `${obligationId} does not hold`,
    toHold: `${obligationId} holds`,
    anchor: target,
    findingId: `f-${obligationId}`,
    target,
  };
}

function review(
  id: string,
  cycle: number,
  over: {
    disputed?: { obligationId: string; target: string }[];
    confirmed?: string[];
    closedRows?: unknown[];
    failedList?: boolean;
  } = {},
  runId = 'run-1',
) {
  const disputed = over.disputed ?? [];
  const attestations = [
    ...disputed.map((d) => ({
      activityType: DOER,
      obligationId: d.obligationId,
      assessment: 'disputed',
    })),
    ...(over.confirmed ?? []).map((obligationId) => ({
      activityType: DOER,
      obligationId,
      assessment: 'confirmed',
    })),
  ];
  const findings = disputed.map((d) => ({
    id: `f-${d.obligationId}`,
    obligationId: d.obligationId,
    anchor: d.target,
    text: `The ${d.target} part misses ${d.obligationId}.`,
    blocking: true,
  }));
  return record(
    id,
    L2,
    `${GATE}--${L2}/cycle-${String(cycle)}`,
    {
      contractId: 'review@1',
      payload: {
        findings,
        attestations,
        ...(over.closedRows !== undefined && { closedRows: over.closedRows }),
      },
      ...(over.failedList !== false && {
        failedList: disputed.map((d) => dispute(d.obligationId, d.target)),
      }),
    },
    runId,
  );
}

const key = (obligationId: string, target: string) =>
  concernKey({ producer: DOER, obligationId }, target);

describe('gate checkpoints on the snapshot (5.9)', () => {
  it('one checkpoint per doer delivery, with its diff from the one before, before and after', () => {
    const gates = gateCheckpointsOf({
      records: [
        design('d1', { summary: 'One table.', risks: 'None.', rollout: 'All at once.' }),
        review('r1', 1, { disputed: [{ obligationId: 'risk#1', target: 'risks' }] }),
        design('d2', { summary: 'One table.', risks: 'Retry twice.', plan: 'Flag first.' }, 2),
        review('r2', 2, { confirmed: ['risk#1'] }),
      ],
      lookup,
    });
    expect(gates).toHaveLength(1);
    const [gate] = gates;
    expect(gate).toMatchObject({ runId: 'run-1', gateStepId: GATE, producer: DOER });
    const [one, two] = gate?.checkpoints ?? [];
    expect(one).toMatchObject({ round: 1, recordId: 'd1', reviewRecordIds: ['r1'], diff: null });
    expect(one?.parts.map((p) => p.part)).toEqual(['summary', 'risks', 'rollout']);
    expect(two).toMatchObject({ round: 2, recordId: 'd2', reviewRecordIds: ['r2'] });
    expect(two?.diff).toMatchObject({
      fromRecordId: 'd1',
      fromRound: 1,
      unchanged: ['summary'],
      changed: [
        {
          part: 'risks',
          before: { text: 'None.', truncated: false },
          after: { text: 'Retry twice.', truncated: false },
        },
      ],
      added: [{ part: 'plan', before: null, after: { text: 'Flag first.' } }],
      removed: [{ part: 'rollout', before: { text: 'All at once.' }, after: null }],
    });
    // The values ride only on the diff; the parts list is names and digests.
    expect(Object.keys(two?.parts.at(0) ?? {})).toEqual(['part', 'digest']);
    expect(two?.ledger).toEqual([
      { producer: DOER, obligationId: 'risk#1', standing: 'confirmed' },
    ]);
  });

  it('derives which concerns closed: raised again, attested and not raised, nobody looked', () => {
    const [gate] = gateCheckpointsOf({
      records: [
        design('d1', { risks: 'a', rollout: 'b', summary: 'c' }),
        review('r1', 1, {
          disputed: [
            { obligationId: 'risk#1', target: 'risks' },
            { obligationId: 'roll#1', target: 'rollout' },
            { obligationId: 'sum#1', target: 'summary' },
          ],
        }),
        design('d2', { risks: 'a2', rollout: 'b2', summary: 'c' }, 2),
        review('r2', 2, {
          disputed: [
            { obligationId: 'risk#1', target: 'risks' },
            { obligationId: 'roll#2', target: 'rollout' },
          ],
          confirmed: ['roll#1'],
        }),
      ],
      lookup,
    });
    const two = gate?.checkpoints.at(1);
    expect(two?.findingsRead).toBe(true);
    expect(two?.previous.map((c) => [c.finding.key, c.status, c.source])).toEqual([
      [key('risk#1', 'risks'), 'not_closed', 'derived'],
      [key('roll#1', 'rollout'), 'closed', 'derived'],
      [key('sum#1', 'summary'), 'unchecked', 'derived'],
    ]);
    expect(two?.raised.map((f) => [f.key, f.isNew])).toEqual([
      [key('risk#1', 'risks'), false],
      [key('roll#2', 'rollout'), true],
    ]);
    // A concern carries what its finding said, joined by the failed entry's finding id.
    expect(two?.raised.at(1)).toMatchObject({
      target: 'rollout',
      reviewers: [L2],
      reviewRecordIds: ['r2'],
      findingId: 'f-roll#2',
      text: 'The rollout part misses roll#2.',
      toHold: 'roll#2 holds',
    });
    // The first checkpoint's concerns are all new, and it has no round before.
    expect(gate?.checkpoints.at(0)?.raised.every((f) => f.isNew)).toBe(true);
    expect(gate?.checkpoints.at(0)?.previous).toEqual([]);
  });

  it('the reviewer’s 5.5 row is the answer, by its key or the key’s readable form', () => {
    const [gate] = gateCheckpointsOf({
      records: [
        design('d1', { risks: 'a', rollout: 'b' }),
        review('r1', 1, {
          disputed: [
            { obligationId: 'risk#1', target: 'risks' },
            { obligationId: 'roll#1', target: 'rollout' },
          ],
        }),
        design('d2', { risks: 'a2', rollout: 'b' }, 2),
        review('r2', 2, {
          confirmed: ['risk#1', 'roll#1'],
          closedRows: [
            {
              id: key('roll#1', 'rollout'),
              status: 'not_closed',
              evidence: ['design#rollout'],
              note: 'Still all at once.',
            },
            { id: 'junk', status: 'maybe' },
            // The readable form of a key — its components decoded — names the same concern.
            { id: `${DOER}:risk#1@risks`, status: 'closed', evidence: ['design#risks'] },
          ],
        }),
      ],
      lookup,
    });
    expect(
      gate?.checkpoints
        .at(1)
        ?.previous.map((c) => [c.finding.obligationId, c.status, c.source, c.evidence, c.note]),
    ).toEqual([
      ['risk#1', 'closed', 'reviewer', ['design#risks'], null],
      ['roll#1', 'not_closed', 'reviewer', ['design#rollout'], 'Still all at once.'],
    ]);
    expect(gate?.checkpoints.at(1)?.previous.at(1)?.answeredBy).toBe(L2);
  });

  it('a round not reviewed yet is pending; a review without a failed list is not read', () => {
    const [gate] = gateCheckpointsOf({
      records: [
        design('d1', { risks: 'a' }),
        review('r1', 1, { disputed: [{ obligationId: 'risk#1', target: 'risks' }] }),
        design('d2', { risks: 'a2' }, 2),
      ],
      lookup,
    });
    expect(gate?.checkpoints.at(1)?.previous.map((c) => [c.status, c.source])).toEqual([
      ['pending', null],
    ]);
    expect(gate?.checkpoints.at(1)?.reviewRecordIds).toEqual([]);

    const [old] = gateCheckpointsOf({
      records: [
        design('d1', { risks: 'a' }),
        review('r1', 1, {
          disputed: [{ obligationId: 'risk#1', target: 'risks' }],
          failedList: false,
        }),
      ],
      lookup,
    });
    expect(old?.reconciliation).toEqual(['r1']);
    expect(old?.checkpoints.at(0)).toMatchObject({
      findingsRead: false,
      raised: [],
      reconciliation: ['r1'],
    });
  });

  it('each run its own gate; a long part is cut and says so; no doer delivery, no gate', () => {
    const long = 'x'.repeat(CHECKPOINT_PART_TEXT_MAX + 50);
    // A gate is found by a record under its step: before its first review starts, the opening
    // delivery alone names none (run-3).
    const gates = gateCheckpointsOf({
      records: [
        design('a1', { risks: 'a' }, 1, 'run-1'),
        review('ra', 1, {}, 'run-1'),
        design('c1', { risks: 'a' }, 1, 'run-3'),
        design('b1', { risks: 'a' }, 1, 'run-2'),
        design('b2', { risks: { long } }, 2, 'run-2'),
      ],
      lookup,
    });
    expect(gates.map((g) => [g.runId, g.checkpoints.map((c) => c.recordId)])).toEqual([
      ['run-1', ['a1']],
      ['run-2', ['b1', 'b2']],
    ]);
    const after = gates.at(1)?.checkpoints.at(1)?.diff?.changed.at(0)?.after;
    expect(after?.truncated).toBe(true);
    expect(after?.text.length).toBeLessThanOrEqual(CHECKPOINT_PART_TEXT_MAX);
    expect(after?.text).toMatch(/more\]$/);

    expect(gateCheckpointsOf({ records: [review('r1', 1)], lookup })).toEqual([]);
  });
});

describe('the reviewer’s closed rows, read tolerantly (5.5 seam)', () => {
  it('reads payload.closedRows; anything else reads as none', () => {
    expect(
      reviewerClosedRowsOf({
        payload: {
          closedRows: [
            { id: 'k', status: 'closed', evidence: ['a.ts:1', 3] },
            { id: 'k2', status: 'not_closed' },
            { status: 'closed' },
          ],
        },
      }),
    ).toEqual([
      { id: 'k', status: 'closed', evidence: ['a.ts:1'], note: null },
      { id: 'k2', status: 'not_closed', evidence: [], note: null },
    ]);
    expect(reviewerClosedRowsOf(null)).toEqual([]);
    expect(reviewerClosedRowsOf({ closedRows: [{ id: 'k', status: 'closed' }] })).toEqual([]);
  });
});
