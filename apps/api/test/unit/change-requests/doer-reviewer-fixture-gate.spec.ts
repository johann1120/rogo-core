import { ActivityFailure, RetryState, TimeoutFailure } from '@temporalio/common';
import type { FlowTurn } from '../../../src/change-requests/core/doer-flows/shared/flow.js';
import { emptyGateCursorSlot } from '../../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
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
  flowTurn?: FlowTurn;
  activityType: string;
  cycle?: number;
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

const CHECK = 'local_verification';

function world(secondFailure = false) {
  const calls: Call[] = [];
  const briefs: (string | null)[] = [];
  let payload = secondFailure
    ? {
        ...FIRST,
        items: [...FIRST.items, { id: 'i3', text: 'also writes the result', traces: 'P9' }],
      }
    : FIRST;
  let latest = delivered(payload);
  let replacement: typeof payload | undefined;
  const exec = vi.fn().mockImplementation((input: Call) => {
    const n = calls.filter((call) => call.activityType === input.activityType).length;
    calls.push(structuredClone(input));
    let outputData: Json;
    if (input.activityType === fixtureLevel.doer) {
      payload = replacement ?? revised(payload, input.failedList ?? []);
      if (secondFailure && n === 0)
        payload = {
          items: payload.items.map((item) => (item.id === 'i1' ? { ...item, traces: 'P9' } : item)),
        };
      latest = delivered(payload);
      outputData = latest;
    } else {
      outputData = reviewed(latest, briefs);
      if (input.flowTurn && outputData['decision'] !== 'approved' && n < (secondFailure ? 2 : 1)) {
        replacement = revised(payload, outputData['failedList'] as FailedEntry[]);
        outputData = { reviewAndDo: true };
      }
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

  it.each([
    'doer-reviewer',
    'doer-review-and-do',
  ] as const)('keeps the original %s dispatch sequence for a single correction', async (name) => {
    const { exec, calls, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name };
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status).toBe('success');
    expect(
      calls.map(({ activityType, cycle, flowTurn, failedList }) => [
        activityType,
        cycle,
        flowTurn?.role,
        flowTurn?.assignment,
        failedList?.map((finding) =>
          finding.source === 'reviewer' ? finding.obligationId : finding.source,
        ),
      ]),
    ).toMatchSnapshot();
  });

  it('preserves every call for explicit classic routing', async () => {
    const traces = [];
    for (const selected of [false, true]) {
      const { exec, calls, ctx } = world();
      const step = gateStep();
      if (selected) step.config.doerFlow = { name: 'doer-reviewer' };
      await runGateCycle(
        ctx,
        step,
        exec,
        vi.fn(() => Promise.resolve()),
        NO_HUMAN,
        PATCHED,
      );
      traces.push(calls);
    }
    expect(traces[1]).toEqual(traces[0]);
  });
  it('continues an important question on the same turn and sends only the new version to a fresh reviewer', async () => {
    const { exec, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name: 'doer-review-and-do' };
    exec.mockResolvedValueOnce({
      activityRecordId: 'ask',
      result: {
        status: 'waiting',
        outputData: null,
        artifacts: [],
        waiting: {
          ticketId: 'ticket',
          slot: {
            changeRequestId: 'cr',
            phaseId: null,
            activityType: 'fixture_review_l2',
            stepKey: 'review-1',
          },
          ask: { askId: 'question' },
        },
      },
    });
    const awaitAnswer = vi.fn(() => Promise.resolve());
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      { ...NO_HUMAN, awaitAnswer },
      PATCHED,
    );
    expect(result.status).toBe('success');
    expect(awaitAnswer).toHaveBeenCalledWith('review-1', 'question');
    expect(exec.mock.calls[1]?.[0]).toMatchObject({
      answerTo: 'question',
      flowTurn: { role: 'review', turn: 1 },
    });
    expect(exec.mock.calls[2]?.[0]).toMatchObject({ flowTurn: { role: 'publish', turn: 1 } });
    expect(exec.mock.calls[3]?.[0]).toMatchObject({ flowTurn: { role: 'review', turn: 2 } });
  });
  it.each([
    ['doer-review-and-do', 0],
    ['doer-reviewer', 1],
  ] as const)('%s asks for the designer panel %i times when a revision is published', async (name, asked) => {
    const { exec, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name };
    const resolve = vi.fn(() => Promise.resolve({ fixture_doer: { kind: 'single' as const } }));
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
      { resolve, frozenSets: { 'fixture-panel': new Set(['fixture_doer']) } },
    );
    expect(result.status, result.errorMessage).toBe('success');
    expect(resolve).toHaveBeenCalledTimes(asked);
  });
  it('passes corrected work to a fresh reviewer after each new delivery', async () => {
    const { exec, calls, ctx } = world(true);
    const step = gateStep();
    step.config.doerFlow = { name: 'doer-review-and-do' };
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status, result.errorMessage).toBe('success');
    expect(
      calls.map(({ flowTurn: t }) => [
        t?.role,
        t?.turn,
        t?.assignment,
        t?.role === 'publish' ? t.revisionId : null,
      ]),
    ).toEqual([
      ['review', 1, 'fixture_review_l2', null],
      ['publish', 1, 'fixture_review_l2', 'fixture_review_l2-1'],
      ['review', 2, 'fixture_review_l2', null],
      ['publish', 2, 'fixture_review_l2', 'fixture_review_l2-2'],
      ['review', 3, 'fixture_review_l2', null],
    ]);
  });
  it('with a check beside the reviewer: the check takes no review turn, a red check goes to the doer, and the doer’s delivery is reviewed by the reviewer', async () => {
    const { exec, calls, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name: 'doer-review-and-do' };
    step.config.validatorActivityTypes = [...step.config.validatorActivityTypes, CHECK];
    const byLevel = step.config.validatorsByLevel;
    if (byLevel)
      step.config.validatorsByLevel = {
        1: [...byLevel[1], CHECK],
        2: [...byLevel[2], CHECK],
        3: [...byLevel[3], CHECK],
      };
    step.config.validatorRoles = { ...step.config.validatorRoles, [CHECK]: 'local_check' };
    const review = exec.getMockImplementation() as (input: Call) => Promise<unknown>;
    let checks = 0;
    exec.mockImplementation((input: Call) => {
      if (input.activityType !== CHECK) return review(input);
      calls.push(structuredClone(input));
      checks += 1;
      return Promise.resolve({
        activityRecordId: `check-${String(checks)}`,
        result: {
          status: 'success',
          outputData:
            checks === 1
              ? { decision: 'rejected', comments: 'lint failed' }
              : { decision: 'approved' },
          artifacts: [],
        },
      });
    });
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status, result.errorMessage).toBe('success');
    expect(
      calls.map(({ activityType, cycle, flowTurn: turn }) => [
        activityType,
        cycle,
        turn?.role ?? null,
        turn?.assignment ?? null,
      ]),
    ).toEqual([
      [CHECK, 1, null, null],
      ['fixture_doer', 2, null, null],
      [CHECK, 2, null, null],
      ['fixture_review_l2', 2, 'review', 'fixture_review_l2'],
      ['fixture_doer', 3, 'publish', 'fixture_review_l2'],
      [CHECK, 3, null, null],
      ['fixture_review_l2', 3, 'review', 'fixture_review_l2'],
    ]);
  });
  it.each([
    1, 2,
  ])('resumes only the interrupted call at index %i with the same owner', async (position) => {
    const { exec, calls, ctx } = world();
    const step = gateStep();
    const state = { ...ctx, gateCursor: emptyGateCursorSlot() };
    step.config.doerFlow = { name: 'doer-review-and-do' };
    const dispatched: Call[] = [];
    const run = () =>
      runGateCycle(
        state,
        step,
        (input) => {
          dispatched.push(structuredClone(input));
          if (dispatched.length === position + 1)
            return Promise.reject(
              new ActivityFailure(
                'timeout',
                'executeActivityFn',
                '1',
                RetryState.MAXIMUM_ATTEMPTS_REACHED,
                'worker',
                new TimeoutFailure('timeout', undefined, 'HEARTBEAT'),
              ),
            );
          return exec(input) as Promise<
            import('../../../src/change-requests/infrastructure/temporal/activities/index.js').ExecuteActivityFnResult
          >;
        },
        vi.fn(() => Promise.resolve()),
        NO_HUMAN,
        PATCHED,
      );
    expect((await run()).interrupted?.cause).toBe('heartbeat');
    expect((await run()).status).toBe('success');
    expect(dispatched.at(position)?.flowTurn).toEqual(dispatched.at(position + 1)?.flowTurn);
    expect(calls.map((c) => c.flowTurn?.role)).toEqual(['review', 'publish', 'review']);
  });
  it('does not accept a successful run without an explicit decision', async () => {
    const { exec, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name: 'doer-review-and-do' };
    exec.mockResolvedValueOnce({
      activityRecordId: 'empty',
      result: { status: 'success', outputData: {}, artifacts: [] },
    });
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status).toBe('blocked');
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it('does not issue a repair turn for a missing verdict', async () => {
    const { exec, ctx } = world();
    const step = gateStep();
    step.config.doerFlow = { name: 'doer-review-and-do' };
    exec.mockResolvedValueOnce({
      activityRecordId: 'broken',
      result: { status: 'failed', errorMessage: 'interrupted', artifacts: [] },
    });
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status).not.toBe('success');
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it('stops without another revision when the final review rejects', async () => {
    const { exec, calls, ctx } = world();
    const step = gateStep();
    step.config.maxCycles = 1;
    const result = await runGateCycle(
      ctx,
      step,
      exec,
      vi.fn(() => Promise.resolve()),
      NO_HUMAN,
      PATCHED,
    );
    expect(result.status).toBe('blocked');
    expect(calls.map((call) => call.activityType)).toEqual(['fixture_review_l2']);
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
    expect(result.activityRecordIds).toEqual([
      'fixture_review_l2-1',
      'fixture_doer-1',
      'fixture_review_l2-2',
    ]);
    expect(calls.map((call) => call.cycle)).toEqual([1, 2, 2]);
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
