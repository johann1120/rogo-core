import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The fixture level through a real gate (design-levels-adoption 1.4): a doer/reviewer pair added
// by its declaration, its two adapters and its one check, its gate row built from the declaration
// as every level's is, run through `runGateCycle` with no Temporal for two cycles.
//
// Cycle 1: the doer's delivery traces an item to an id its parent does not have. Its check is
// advisory, so the submit is not refused — the result is recorded on the delivery, and the
// reviewer reads it in its brief (it does not re-derive it) and sends the item back. The revise
// edits that one item through the doer adapter's `apply`; its gate passes, nothing is recorded,
// and cycle 2's reviewer, whose brief now carries no check result, approves.

import { describe, expect, it, vi } from 'vitest';

import { gateRowConfigOf } from '../../../src/change-requests/core/doer-reviewer/gate-rows.js';
import { recordedChecksIn } from '../../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import { parseStepTable } from '../../../src/change-requests/core/pipeline/parse-step.js';
import type { StepTableRow } from '../../../src/change-requests/core/pipeline/step-tables.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { judgeGate } from '../../../src/change-requests/core/structured-contract/obligations.js';
import type {
  GateConvergenceDeps,
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  type FixtureGateContext,
  type FixturePayload,
  fixtureDoerAdapter,
  fixtureDoerContract,
  fixtureDoerOutput,
} from '../../_helpers/fixture-level/doer.js';
import { fixtureLevel } from '../../_helpers/fixture-level/level.js';
import { FIXTURE_REGISTRY } from '../../_helpers/fixture-level/registry.js';
import {
  type FixtureReviewPayload,
  fixtureReviewBrief,
  fixtureReviewerAdapter,
} from '../../_helpers/fixture-level/reviewer.js';

type Json = Record<string, unknown>;

const PATCHED: PatchCheck = () => true;
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in these runs
  },
};

// The parent level's ids the fixture's items trace to.
const CTX: FixtureGateContext = { parentIds: ['P1', 'P2'] };

const FIRST: FixturePayload = {
  items: [
    { id: 'i1', text: 'reads the input', traces: 'P1' },
    { id: 'i2', text: 'writes the result', traces: 'P9' },
  ],
};

// The fixture's gate row, built from its declaration the way the step tables build every level's.
function gateStep() {
  const row: StepTableRow = {
    stepIndex: 3,
    kind: 'gate_cycle',
    config: gateRowConfigOf(fixtureLevel, FIXTURE_REGISTRY.levels, {
      max_cycles: 3,
      on_block: 'notify_human',
      on_exhausted: 'block',
      label: 'Fixture review',
    }),
  };
  const [step] = parseStepTable([row], (index) => `fixture-${String(index)}`);
  if (step?.kind !== 'gate_cycle') throw new Error('the fixture row is a gate');
  return step;
}

interface Call {
  activityType: string;
  failedList?: FailedEntry[];
}

// The doer's delivery as its contract judges and records it; a refused one fails the test.
function delivered(payload: FixturePayload): Json {
  expect(judgeGate(fixtureDoerContract, payload, CTX)).toBeNull();
  return fixtureDoerOutput(payload, CTX);
}

// The reviewer reads its brief over the doer's latest output and judges from what the doer's check
// recorded: an untraced item is sent back, targeting its part.
function reviewed(latest: Json, briefs: (string | null)[]): Json {
  const brief = fixtureReviewBrief(latest);
  briefs.push(brief);
  const untraced = recordedChecksIn(latest).flatMap((check) =>
    check.items.filter((item) => item.outcome === 'flagged').map((item) => item.id),
  );
  const payload: FixtureReviewPayload = {
    verdict: untraced.length === 0 ? 'approve' : 'revise',
    comments: untraced.map((id, at) => ({
      id: `c${String(at + 1)}`,
      text: `${id} traces no parent id`,
      target: `item ${id}`,
      blocking: true,
    })),
  };
  const findings = fixtureReviewerAdapter.findingsOf(payload).filter((f) => f.blocking);
  if (findings.length === 0) return { decision: 'approved', payload };
  return {
    decision: 'rejected',
    comments: findings.map((finding) => finding.text).join('\n'),
    payload,
    failedList: findings.map(
      (finding): FailedEntry => ({
        source: 'reviewer',
        reviewer: 'fixture_review_l2',
        producer: 'fixture_doer',
        obligationId: `fixture.trace#${finding.id}`,
        ledgerDigest: null,
        deliveryRecordId: null,
        reason: finding.text,
        toHold: 'the item traces to a parent id',
        anchor: finding.anchor,
        findingId: finding.id,
        target: finding.target ?? '',
      }),
    ),
  };
}

// The revise: one edit per failed entry, applied by the doer adapter to the delivery it revises.
function revised(prev: FixturePayload, failed: readonly FailedEntry[]): FixturePayload {
  const applied = fixtureDoerAdapter.apply(
    prev,
    failed.flatMap((entry) => {
      const part = entry.source === 'reviewer' ? entry.target : undefined;
      const item = prev.items.find((candidate) => `item ${candidate.id}` === part);
      return item === undefined || part === undefined
        ? []
        : [{ op: 'replace' as const, part, value: { ...item, traces: 'P2' } }];
    }),
  );
  if ('error' in applied) throw new Error(applied.error);
  return applied.payload as unknown as FixturePayload;
}

function world() {
  const calls: Call[] = [];
  const briefs: (string | null)[] = [];
  let payload = FIRST;
  let latest = delivered(payload);
  const exec = vi.fn().mockImplementation((input: Call) => {
    const n = calls.filter((call) => call.activityType === input.activityType).length;
    calls.push(structuredClone(input));
    let outputData: Json;
    if (input.activityType === fixtureLevel.doer) {
      payload = revised(payload, input.failedList ?? []);
      latest = delivered(payload);
      outputData = latest;
    } else {
      outputData = reviewed(latest, briefs);
    }
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: { status: 'success', outputData, artifacts: [] },
    });
  });
  const convergence = {
    patched: vi.fn(() => true),
    checkpoints: vi.fn(() => Promise.resolve({ text: '' })),
  } satisfies GateConvergenceDeps;
  const ctx = {
    correlationId: 'corr-fixture',
    changeRequestId: 'cr-fixture',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    convergence,
  };
  return { exec, calls, briefs, ctx, payload: () => payload };
}

describe('the fixture level through a two-cycle gate', () => {
  it('builds its gate row from its declaration: its doer produces, its level-2 reviewer reviews', () => {
    const step = gateStep();
    expect(step.config.producerActivityType).toBe('fixture_doer');
    expect(step.config.completionPolicy).toEqual(fixtureLevel.completion);
    expect(step.config.validatorsByLevel?.[2]).toEqual(['fixture_review_l2']);
  });

  it('records its advisory check on the first delivery; the reviewer reads it, sends it back, then approves the revise', async () => {
    const { exec, calls, briefs, ctx, payload } = world();
    const result = await runGateCycle(
      ctx,
      gateStep(),
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );

    expect(result.status).toBe('success');
    expect(calls.map((call) => call.activityType)).toEqual([
      'fixture_review_l2',
      'fixture_doer',
      'fixture_review_l2',
    ]);
    // Cycle 1's brief carried the check's result, by the registered check's own description.
    expect(briefs[0]).toContain('## Checked at the submit');
    expect(briefs[0]).toContain(
      `\`fixture.trace\` (advisory): ${FIXTURE_REGISTRY.check('fixture.trace').describe}`,
    );
    expect(briefs[0]).toContain('part `i2`: flagged (fixture_untraced)');
    // The revise was handed the one item to fix, and fixed only it.
    expect(
      calls[1]?.failedList?.map((entry) => (entry.source === 'reviewer' ? entry.reason : null)),
    ).toEqual(['i2 traces no parent id']);
    expect(fixtureDoerAdapter.whatChanged(FIRST, payload())).toEqual(['item i2']);
    // Cycle 2: nothing recorded, so the brief reads as one with no checks.
    expect(briefs[1]).not.toContain('Checked at the submit');
  });
});
