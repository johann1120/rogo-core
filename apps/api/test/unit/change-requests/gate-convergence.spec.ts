import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The convergence rule in the gate cycle (verified-review-cycle 8.2, 8.3), driven through
// `runGateCycle` with scripted reviewer and revise outputs, no Temporal: after a real fix attempt,
// a round that fixed no more than it raised — or raised again a concern the revise claimed to fix
// — gets no further revise; the gate parks on one question to the person. Behind its own marker
// (`gate-convergence-ask`), asked only where the rule would ask.

import { describe, expect, it, vi } from 'vitest';

import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { concernKeyOfEntry } from '../../../src/change-requests/core/review-protocol/concern-key.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type {
  GateConvergenceDeps,
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

type Json = Record<string, unknown>;
type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

const PATCHED: PatchCheck = () => true;
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in these runs
  },
};

function finding(obligationId: string, target: string, toHold: string): ReviewerEntry {
  return {
    source: 'reviewer',
    reviewer: 'reviewer',
    producer: 'producer',
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: null,
    reason: `${obligationId} on ${target} does not hold`,
    toHold,
    anchor: null,
    findingId: null,
    target,
  };
}

const A = finding('p#1', 'P1', 'A holds');
const B = finding('p#2', 'P2', 'B holds');
const C = finding('p#3', 'P3', 'C holds');

function rejected(entries: readonly ReviewerEntry[], closed: readonly ReviewerEntry[] = []): Json {
  return {
    decision: 'rejected',
    comments: 'not yet',
    payload: {
      verdict: 'revise',
      closedRows: closed.map((entry) => ({
        id: concernKeyOfEntry(entry),
        status: 'closed',
        evidence: [entry.target],
      })),
    },
    failedList: entries,
  };
}

function approved(closed: readonly ReviewerEntry[] = []): Json {
  return {
    decision: 'approved',
    payload: {
      verdict: 'approve',
      closedRows: closed.map((entry) => ({
        id: concernKeyOfEntry(entry),
        status: 'closed',
        evidence: [entry.target],
      })),
    },
  };
}

// A revise that claims to fix every entry it was handed, one `fixes` row per part.
function revisedAll(handed: readonly ReviewerEntry[]): Json {
  return {
    payload: {
      fixes: handed.map((entry, index) => ({
        part: entry.target,
        entries: [failedEntryId(entry, index)],
        reason: 'changed to hold it',
      })),
    },
  };
}

interface Call {
  activityType: string;
  failedList?: FailedEntry[];
}

function scripted(reviews: readonly Json[], revises: readonly Json[] = []) {
  const calls: Call[] = [];
  const exec = vi.fn().mockImplementation((input: Call) => {
    const n = calls.filter((call) => call.activityType === input.activityType).length;
    calls.push(structuredClone(input));
    const outputData =
      input.activityType === 'reviewer'
        ? (reviews.at(Math.min(n, reviews.length - 1)) ?? null)
        : (revises.at(n) ?? revisedAll((input.failedList ?? []) as ReviewerEntry[]));
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: { status: 'success', outputData, artifacts: [] },
    });
  });
  return { exec, calls };
}

function gate(onBlock: 'notify_human' | 'fail' = 'notify_human') {
  return {
    id: 'gate-converge',
    stepIndex: 3,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['reviewer'],
      maxCycles: 5,
      approvalPolicy: 'all',
      onBlock,
    },
  } satisfies Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
}

function world(options: { marker?: boolean; runsToMax?: boolean } = {}) {
  const convergence = {
    patched: vi.fn(() => options.marker ?? true),
    checkpoints: vi.fn((recordId: string) =>
      Promise.resolve({ text: `Checkpoint 1 → checkpoint 2 (\`${recordId}\`): \`P1\` changed` }),
    ),
    ...(options.runsToMax !== undefined && { runsToMax: vi.fn(() => options.runsToMax === true) }),
  } satisfies GateConvergenceDeps;
  const ctx = {
    correlationId: 'corr-converge',
    changeRequestId: 'cr-converge',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    convergence,
  };
  return { ctx, convergence };
}

const publish = vi.fn(() => Promise.resolve());

function producerCalls(calls: readonly Call[]): number {
  return calls.filter((call) => call.activityType === 'producer').length;
}

describe('gate convergence rule (verified-review-cycle 8.2)', () => {
  it('a first rejection revises as today', async () => {
    const { ctx, convergence } = world();
    const { exec, calls } = scripted([rejected([A, B]), approved([A, B])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(1);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('a round with new ≥ fixed asks the person instead of revising', async () => {
    const { ctx, convergence } = world();
    // Round 2 closes A and raises B and C: 1 fixed, 2 new.
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('blocked');
    expect(producerCalls(calls)).toBe(1);
    expect(convergence.patched).toHaveBeenCalledTimes(1);
    // Checkpoint N+1 is the revise round 2 judged.
    expect(convergence.checkpoints).toHaveBeenCalledWith('producer-1');
    expect(result.outputData?.['convergence']).toMatchObject({
      round: 2,
      producer: 'producer',
      handed: 1,
      fixed: 1,
      new: 2,
      open: 2,
      repeated: 0,
      because: ['no_progress'],
      checkpointRecordId: 'producer-1',
    });
    expect(result.errorMessage).toContain('The producer review is not converging: round 2 fixed 1');
    expect(result.errorMessage).toContain('## New this round');
    expect(result.errorMessage).toContain('## What the revise tried');
    expect(result.errorMessage).toContain('`P1` changed');
  });

  it('a round that closes everything passes', async () => {
    const { ctx, convergence } = world();
    const { exec, calls } = scripted([rejected([A, B]), approved([A, B])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(1);
    expect(convergence.checkpoints).not.toHaveBeenCalled();
  });

  it('an unresolved repeat asks', async () => {
    const { ctx } = world();
    // Round 2 closes B and C (2 fixed, 0 new) but raises A again: the revise claimed to fix it.
    const { exec, calls } = scripted([rejected([A, B, C]), rejected([A], [B, C])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('blocked');
    expect(producerCalls(calls)).toBe(1);
    expect(result.outputData?.['convergence']).toMatchObject({
      fixed: 2,
      new: 0,
      repeated: 1,
      because: ['repeat'],
      repeatedEntryIds: ['reviewer:producer:p#1'],
    });
    expect(result.errorMessage).toContain('## Raised again after a revise that claimed to fix it');
  });

  it('a different defect on the same obligation is not a repeat: the gate revises', async () => {
    const { ctx, convergence } = world();
    // Round 2 closes A and B and raises p#1 on another part: 2 fixed, 1 new, no repeat.
    const { exec, calls } = scripted([
      rejected([A, B]),
      rejected([finding('p#1', 'P9', 'A holds')], [A, B]),
      approved(),
    ]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('the same obligation and part asking for another thing to hold is not a repeat either', async () => {
    const { ctx, convergence } = world();
    const { exec, calls } = scripted([
      rejected([A, B]),
      rejected([finding('p#1', 'P1', 'A is logged as well')], [B]),
      approved(),
    ]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('a history recorded before the marker revises as it did then', async () => {
    const { ctx, convergence } = world({ marker: false });
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A]), approved()]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.patched).toHaveBeenCalledTimes(1);
    expect(convergence.checkpoints).not.toHaveBeenCalled();
  });

  it('a gate authored onBlock: fail has no one to ask and revises', async () => {
    const { ctx, convergence } = world();
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A]), approved()]);
    const result = await runGateCycle(ctx, gate('fail'), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('Resume of the question sends the revise: the gate re-enters at it', async () => {
    const { ctx } = world();
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A]), approved([B, C])]);
    const asked = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(asked.status).toBe('blocked');
    const resumed = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(resumed.status).toBe('success');
    expect(calls.map((call) => call.activityType)).toEqual([
      'reviewer',
      'producer',
      'reviewer',
      'producer',
      'reviewer',
    ]);
    // The second revise was handed round 2's findings.
    expect(calls.at(3)?.failedList?.map((entry) => (entry as ReviewerEntry).obligationId)).toEqual([
      'p#2',
      'p#3',
    ]);
  });

  it('a checkpoint read that fails still asks, saying why the text is missing', async () => {
    const { ctx, convergence } = world();
    convergence.checkpoints.mockRejectedValueOnce(new Error('records unavailable'));
    const { exec } = scripted([rejected([A]), rejected([B, C], [A])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toContain('Not read: records unavailable');
  });
});

// The ask retired (prod nexus-pipeline CR-3, 2026-11-16): behind `gate-convergence-runs-to-max`
// the gate never asks on convergence — it revises until the reviewers approve or the round budget
// runs out. A history recorded before that marker asks as it did.
describe('gate convergence: runs to the round budget (gate-convergence-runs-to-max)', () => {
  it('new ≥ fixed revises instead of asking, and the next round approves', async () => {
    const { ctx, convergence } = world({ runsToMax: true });
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A]), approved([B, C])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.runsToMax).toHaveBeenCalledTimes(1);
    expect(convergence.patched).not.toHaveBeenCalled();
    expect(convergence.checkpoints).not.toHaveBeenCalled();
  });

  it('a repeat revises too', async () => {
    const { ctx, convergence } = world({ runsToMax: true });
    const { exec, calls } = scripted([rejected([A]), rejected([A]), approved([A])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(producerCalls(calls)).toBe(2);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('a reviewer that never approves runs the gate to its budget, which parks it — never the ask', async () => {
    const { ctx, convergence } = world({ runsToMax: true });
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage ?? '').not.toContain('not converging');
    expect(calls.filter((call) => call.activityType === 'reviewer')).toHaveLength(5);
    expect(convergence.patched).not.toHaveBeenCalled();
  });

  it('a history recorded before the marker asks as it did', async () => {
    const { ctx, convergence } = world({ runsToMax: false });
    const { exec, calls } = scripted([rejected([A]), rejected([B, C], [A])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toContain('is not converging');
    expect(producerCalls(calls)).toBe(1);
    expect(convergence.runsToMax).toHaveBeenCalledTimes(1);
    expect(convergence.patched).toHaveBeenCalledTimes(1);
  });

  it('a round the rule would not ask on asks neither marker', async () => {
    const { ctx, convergence } = world({ runsToMax: true });
    const { exec } = scripted([rejected([A, B]), rejected([C], [A, B]), approved([C])]);
    const result = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, PATCHED);
    expect(result.status).toBe('success');
    expect(convergence.runsToMax).not.toHaveBeenCalled();
    expect(convergence.patched).not.toHaveBeenCalled();
  });
});
