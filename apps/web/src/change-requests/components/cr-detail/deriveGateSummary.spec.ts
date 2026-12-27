// `deriveGateSummary` is a pure selector — no rendering here, just the model.
// `GateSummary.spec.tsx` covers what the row actually shows on screen.

import { describe, expect, it } from 'vitest';
import {
  activityStep,
  definition,
  gateBudget,
  gateStep,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { GateCycleStepConfig } from '../../lib/snapshotTypes';
import { phaseStepNodeId } from '../WorkflowGraph/stepMeta';

import { deriveGateSummary } from './deriveGateSummary';
import {
  codeFixSnapshot,
  fixingReview,
  handoffReview,
  handoffSnapshot,
  independentApproval,
  publishedFix,
} from './review/__fixtures__/developerReviewAndFix';
import { reviewAndFixSnapshot, reviewOne } from './review/__fixtures__/reviewAndFix';

// `discountable` and `levelSource` are real on the wire (the domain config,
// core/domain/workflow.ts) but not typed on the client's
// `GateCycleStepConfig` — built as a plain object and cast, exactly as
// `deriveGateSummary` itself has to read them defensively rather than by type.
function discountableGate(): GateCycleStepConfig {
  const raw = {
    producerActivityType: 'solution_architect',
    validatorActivityTypes: ['design_review_l1'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    discountable: true,
    levelSource: 0,
  };
  return raw as unknown as GateCycleStepConfig;
}

// `gateStep()`'s default id, shared by every test that doesn't override it —
// every validator on that one step carries the same nodeId (CR-level: the id
// itself; phase-level: `phaseStepNodeId(phaseId, id)`).
const GATE_NODE_ID = 'step-gate';

describe('deriveGateSummary', () => {
  it('returns null for no record', () => {
    expect(deriveGateSummary(snapshot(), null)).toBeNull();
  });

  it('returns null when the record’s step is not part of any gate', () => {
    const snap = snapshot({
      workflowDefinition: definition([activityStep({ activityType: 'design_triage' })]),
    });
    expect(deriveGateSummary(snap, record({ activityType: 'design_triage' }))).toBeNull();
  });

  it('returns null when the record carries no gate cycle', () => {
    const snap = snapshot({ workflowDefinition: definition([gateStep()]) });
    expect(deriveGateSummary(snap, record({ activityType: 'design_review' }))).toBeNull();
  });

  it('returns null for the producer’s own first output (cycle 1 is not a redo)', () => {
    const snap = snapshot({ workflowDefinition: definition([gateStep()]) });
    const producerRecord = record({
      activityType: 'design',
      inputData: { parameters: { cycle: 1 } },
    });
    expect(deriveGateSummary(snap, producerRecord)).toBeNull();
  });

  // _plans/review-override.md — an operator passed the parked round by hand.
  it('carries the override of this gate that came after the record, and no older one', () => {
    const reviewer = record({
      id: 'rec-final',
      activityType: 'cr_reviewer',
      inputData: { parameters: { cycle: 1 } },
      outputData: { decision: 'rejected' },
      startedAt: '2026-09-26T02:26:29.000Z',
    });
    const override = {
      phaseId: null,
      stepIndex: 8,
      producer: 'cr_reviewer',
      by: 'u-1',
      reason: 'counted _rogo/ records',
      blockedReason: 'gate cycle: 1 cycles exhausted',
      occurredAt: '2026-09-26T02:40:00.000Z',
    };
    const gate = gateStep({
      config: {
        producerActivityType: 'cr_reviewer',
        validatorActivityTypes: ['cr_reviewer'],
        maxCycles: 1,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const overridden = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [reviewer],
      gateOverrides: [override],
    });
    expect(deriveGateSummary(overridden, reviewer)?.override).toEqual(override);

    // A redo after the override ran the gate again: the new round is not it.
    const rerun = { ...reviewer, id: 'rec-final-2', startedAt: '2026-09-26T03:00:00.000Z' };
    const redone = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [rerun],
      gateOverrides: [override],
    });
    expect(deriveGateSummary(redone, rerun)?.override).toBeNull();
  });

  it('summarizes a validator’s own cycle, with one chip per sibling at that cycle', () => {
    const l2 = record({
      id: 'rec-l2',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'revise' } },
    });
    const security = record({
      id: 'rec-security',
      activityType: 'design_review_security',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'approve' } },
    });
    const snap = snapshot({
      workflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'solution_architect',
            validatorActivityTypes: ['design_review_l2', 'design_review_security'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      crActivityRecords: [l2, security],
      activities: [
        { activityType: 'design_review_l2', displayName: 'Design Review L2' },
        { activityType: 'design_review_security', displayName: 'Design Review Security' },
      ],
    });

    expect(deriveGateSummary(snap, l2)).toEqual({
      cycle: 1,
      maxCycles: 3,
      budget: {
        physicalCycle: 1,
        reviewRounds: 1,
        roundAllowance: 3,
        baseRoundAllowance: 3,
        checkFailures: 0,
        checkAllowance: 5,
      },
      override: null,
      validators: [
        {
          activityType: 'design_review_l2',
          label: 'L2',
          verdictLabel: 'revision requested',
          tone: 'text-warning',
          severity: 'blocking',
          nodeId: GATE_NODE_ID,
        },
        {
          activityType: 'design_review_security',
          label: 'Security',
          verdictLabel: 'approved',
          tone: 'text-success',
          severity: 'pass',
          nodeId: GATE_NODE_ID,
        },
      ],
    });
  });

  it('excludes a validator’s stale record from an earlier cycle', () => {
    const round1 = record({
      id: 'rec-r1',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'revise' } },
    });
    const round2 = record({
      id: 'rec-r2',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 2 } },
      outputData: { payload: { verdict: 'approve' } },
    });
    const snap = snapshot({
      workflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'solution_architect',
            validatorActivityTypes: ['design_review_l2'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      crActivityRecords: [round1, round2],
      activities: [{ activityType: 'design_review_l2', displayName: 'Design Review L2' }],
    });

    const result = deriveGateSummary(snap, round2);
    expect(result?.validators).toEqual([
      {
        activityType: 'design_review_l2',
        label: 'L2',
        verdictLabel: 'approved',
        tone: 'text-success',
        severity: 'pass',
        nodeId: GATE_NODE_ID,
      },
    ]);
  });

  // CR-8: at level 3 the gate wants four reviewers. Three recorded verdicts;
  // `design_review_l3` threw `IndependenceViolationError` before its record
  // was written. Dropping the row it never wrote showed three approvals and
  // no sign a fourth was owed — the page read "approved" while the gate had
  // not passed and the producer was going round again.
  it('shows a validator the level expected but that produced no record', () => {
    const raw = {
      producerActivityType: 'solution_architect',
      validatorActivityTypes: [
        'design_review_cost',
        'design_review_l3',
        'design_review_ops',
        'design_review_security',
      ],
      validatorsByLevel: {
        '3': [
          'design_review_l3',
          'design_review_security',
          'design_review_ops',
          'design_review_cost',
        ],
      },
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      levelSource: 0,
    };
    const gate = gateStep({ config: raw as unknown as GateCycleStepConfig });
    const triage = activityStep({ stepIndex: 0, activityType: 'design_triage' });
    const triageRecord = record({
      id: 'rec-triage',
      activityType: 'design_triage',
      outputData: { assuranceLevel: 3 },
    });
    const ran = (id: string, activityType: string) =>
      record({
        id,
        activityType,
        inputData: { parameters: { cycle: 1 } },
        outputData: { payload: { verdict: 'approve' } },
      });

    const summary = deriveGateSummary(
      snapshot({
        workflowDefinition: definition([triage, gate]),
        crActivityRecords: [
          triageRecord,
          ran('rec-cost', 'design_review_cost'),
          ran('rec-ops', 'design_review_ops'),
          ran('rec-sec', 'design_review_security'),
        ],
      }),
      ran('rec-cost', 'design_review_cost'),
    );

    // All four the level asked for, in the level's order — not the three that
    // happen to have rows.
    expect(summary?.validators.map((v) => v.activityType)).toEqual([
      'design_review_l3',
      'design_review_security',
      'design_review_ops',
      'design_review_cost',
    ]);
    const l3 = summary?.validators.find((v) => v.activityType === 'design_review_l3');
    expect(l3?.verdictLabel).toBe('no result');
    expect(l3?.tone).toBe('text-destructive');
    expect(l3?.severity).toBe('blocking');
  });

  // pipeline-efficiency #10 — the phase gate runs its check first and the
  // review only on a pass (`verify-before-review`): a round whose check
  // failed owes no review, and must not say "no result" for one.
  it('shows a review left out behind a failed check as not run, not as missing', () => {
    const gate = gateStep({
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l1', 'local_verification'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const check = record({
      id: 'rec-lv',
      activityType: 'local_verification',
      inputData: { parameters: { cycle: 1 } },
      outputData: { shape: 'system_result', decision: 'rejected' },
    });
    const summary = deriveGateSummary(
      snapshot({ workflowDefinition: definition([gate]), crActivityRecords: [check] }),
      check,
    );
    const review = summary?.validators.find((v) => v.activityType === 'code_review_l1');
    expect(review?.verdictLabel).toBe('not run — checks failed');
    expect(review?.severity).toBe('neutral');
    expect(review?.tone).toBe('text-muted-foreground');
    const verification = summary?.validators.find((v) => v.activityType === 'local_verification');
    expect(verification?.severity).toBe('blocking');
  });

  // A producer's redo record files under the round it is FEEDING (cycle
  // N+1) — the same number that round's own validators will use once they
  // run. Viewed right after the redo (before that round's validators exist),
  // the row still shows the cycle count with no chips yet; once the round
  // runs, the same producer record's summary picks the chips up.
  it('shows a producer’s revise turn (cycle 2+) with whatever that round’s validators have said so far', () => {
    const gate = gateStep({
      config: {
        producerActivityType: 'solution_architect',
        validatorActivityTypes: ['design_review_l2'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const producerRedo = record({
      id: 'rec-producer-redo',
      activityType: 'solution_architect',
      inputData: { parameters: { cycle: 2 } },
    });
    const round1Validator = record({
      id: 'rec-r1v',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'revise' } },
    });

    const beforeRound2 = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [round1Validator, producerRedo],
    });
    expect(deriveGateSummary(beforeRound2, producerRedo)).toEqual({
      cycle: 2,
      maxCycles: 3,
      budget: {
        physicalCycle: 2,
        reviewRounds: 2,
        roundAllowance: 3,
        baseRoundAllowance: 3,
        checkFailures: 0,
        checkAllowance: 5,
      },
      override: null,
      validators: [],
    });

    const round2Validator = record({
      id: 'rec-r2v',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 2 } },
      outputData: { payload: { verdict: 'approve' } },
    });
    const afterRound2 = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [round1Validator, producerRedo, round2Validator],
      activities: [{ activityType: 'design_review_l2', displayName: 'Design Review L2' }],
    });
    expect(deriveGateSummary(afterRound2, producerRedo)?.validators).toEqual([
      {
        activityType: 'design_review_l2',
        label: 'L2',
        verdictLabel: 'approved',
        tone: 'text-success',
        severity: 'pass',
        nodeId: GATE_NODE_ID,
      },
    ]);
  });

  // The effective budget is the api's (stage 3, 6a): the snapshot's
  // `gateBudgets`, worked out as the workflow does — at assurance level 1 the
  // design review runs 2 cycles instead of its stated 3. The web reads it and
  // no longer works the discount out itself.
  describe('effective maxCycles', () => {
    const validator = record({
      id: 'rec-v',
      activityType: 'design_review_l1',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'approve' } },
    });
    const base = {
      workflowDefinition: definition([gateStep({ stepIndex: 1, config: discountableGate() })]),
      crActivityRecords: [validator],
      activities: [{ activityType: 'design_review_l1', displayName: 'Design Review L1' }],
    };

    it("reads the gate's budget from the snapshot", () => {
      const snap = snapshot({
        ...base,
        gateBudgets: [
          gateBudget({ stepId: GATE_NODE_ID, stepKey: `cr/${GATE_NODE_ID}`, maxCycles: 2 }),
        ],
      });
      expect(deriveGateSummary(snap, validator)?.maxCycles).toBe(2);
    });

    it('reads the stated budget when the snapshot carries none for the step', () => {
      const snap = snapshot({
        ...base,
        gateBudgets: [
          gateBudget({ stepId: 'another-gate', stepKey: 'cr/another-gate', maxCycles: 1 }),
        ],
      });
      expect(deriveGateSummary(snap, validator)?.maxCycles).toBe(3);
    });
  });

  // The whole record as an old code review stored it — `changedLoc`, findings, the hoisted
  // decision (cr-throughput-review-and-verification, Phase 0.2). The submit loses
  // `split_required` and `changedLoc` in Phase 1; the chip keeps their label and colour.
  it('reads a stored split_required review carrying changedLoc with a destructive tone', () => {
    const l1 = record({
      id: 'rec-code-l1',
      phaseId: 'phase-1',
      activityType: 'code_review_l1',
      inputData: { parameters: { cycle: 1 } },
      outputData: {
        contractId: 'code_review@1',
        decision: 'rejected',
        payload: {
          verdict: 'split_required',
          changedLoc: 1900,
          suppressedNitCount: 0,
          summary: ['1900 changed lines is past the review window.'],
          findings: [
            {
              id: 'f1',
              file: 'apps/web/src/page.tsx',
              line: 12,
              quote: 'const height = measure(container);',
              finding: ['The height is read before the container mounts.'],
              category: 'correctness',
              severity: 'major',
              verification: 'static_confirmed',
            },
          ],
        },
      },
    });
    const snap = snapshot({
      phaseWorkflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: ['code_review_l1'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      phases: [{ phase: phase({ id: 'phase-1' }), activityRecords: [l1] }],
      activities: [{ activityType: 'code_review_l1', displayName: 'Code Review L1' }],
    });
    expect(deriveGateSummary(snap, l1)?.validators).toEqual([
      {
        activityType: 'code_review_l1',
        label: 'L1',
        verdictLabel: 'split required',
        tone: 'text-destructive',
        severity: 'blocking',
        nodeId: phaseStepNodeId('phase-1', GATE_NODE_ID),
      },
    ]);
  });

  it('reads a code-review validator’s split_required verdict with a destructive tone', () => {
    const l1 = record({
      id: 'rec-code-l1',
      phaseId: 'phase-1',
      activityType: 'code_review_l1',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'split_required' } },
    });
    const snap = snapshot({
      phaseWorkflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: ['code_review_l1'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      phases: [{ phase: phase({ id: 'phase-1' }), activityRecords: [l1] }],
      activities: [{ activityType: 'code_review_l1', displayName: 'Code Review L1' }],
    });
    expect(deriveGateSummary(snap, l1)?.validators).toEqual([
      {
        activityType: 'code_review_l1',
        label: 'L1',
        verdictLabel: 'split required',
        tone: 'text-destructive',
        severity: 'blocking',
        nodeId: phaseStepNodeId('phase-1', GATE_NODE_ID),
      },
    ]);
  });

  it('reads the hoisted decision when a sibling has no contract verdict (the prose merge gate)', () => {
    const merge = record({
      id: 'rec-merge',
      activityType: 'cr_reviewer',
      inputData: { parameters: { cycle: 1 } },
      outputData: { decision: 'approved', comments: 'Looks good.' },
    });
    const snap = snapshot({
      workflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'cr_reviewer',
            validatorActivityTypes: ['cr_reviewer'],
            maxCycles: 1,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      crActivityRecords: [merge],
      activities: [{ activityType: 'cr_reviewer', displayName: 'CR Reviewer' }],
    });
    expect(deriveGateSummary(snap, merge)?.validators).toEqual([
      {
        activityType: 'cr_reviewer',
        label: 'CR Reviewer',
        verdictLabel: 'approved',
        tone: 'text-success',
        severity: 'pass',
        nodeId: GATE_NODE_ID,
      },
    ]);
  });

  it('shows a pending chip for a validator that has neither a verdict nor a decision yet', () => {
    const running = record({
      id: 'rec-running',
      activityType: 'design_review_l2',
      status: 'in_progress',
      inputData: { parameters: { cycle: 1 } },
      outputData: null,
    });
    const gate = gateStep({
      config: {
        producerActivityType: 'design',
        validatorActivityTypes: ['design_review_l2'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [running],
      activities: [{ activityType: 'design_review_l2', displayName: 'Design Review L2' }],
    });
    expect(deriveGateSummary(snap, running)?.validators).toEqual([
      {
        activityType: 'design_review_l2',
        label: 'L2',
        verdictLabel: 'pending',
        tone: 'text-muted-foreground',
        severity: 'neutral',
        nodeId: GATE_NODE_ID,
      },
    ]);
  });

  // design-review-convergence 8.4: a reviewer that asked the doer questions has a provisional
  // verdict until its re-run with the answers replaces it — neither the pass nor the block.
  it('reads a verdict that asked the doer questions as provisional, and its re-run as final', () => {
    const asking = record({
      id: 'rec-asking',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 1 } },
      outputData: {
        contractId: 'design_review@1',
        payload: { verdict: 'revise' },
        questions: [{ id: 'q1', text: 'Is the key stable?' }],
      },
    });
    const gate = gateStep({
      config: {
        producerActivityType: 'design',
        validatorActivityTypes: ['design_review_l2'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const activities = [{ activityType: 'design_review_l2', displayName: 'Design Review L2' }];
    const provisional = deriveGateSummary(
      snapshot({ workflowDefinition: definition([gate]), crActivityRecords: [asking], activities }),
      asking,
    );
    expect(provisional?.validators).toEqual([
      {
        activityType: 'design_review_l2',
        label: 'L2',
        verdictLabel: 'revision requested (provisional)',
        tone: 'text-warning',
        severity: 'neutral',
        nodeId: GATE_NODE_ID,
      },
    ]);

    const rerun = record({
      id: 'rec-rerun',
      activityType: 'design_review_l2',
      inputData: { parameters: { cycle: 1, supersedesRecordId: 'rec-asking' } },
      outputData: { contractId: 'design_review@1', payload: { verdict: 'approve' } },
    });
    const final = deriveGateSummary(
      snapshot({
        workflowDefinition: definition([gate]),
        crActivityRecords: [asking, rerun],
        activities,
      }),
      rerun,
    );
    expect(final?.validators[0]).toMatchObject({ severity: 'pass' });
    expect(final?.validators[0]?.verdictLabel).not.toContain('provisional');
  });

  it('shows a rejected chip, not pending, for a validator whose OWN submission failed its contract', () => {
    const rejected = record({
      id: 'rec-rejected',
      activityType: 'design_review_l2',
      status: 'waiting',
      inputData: { parameters: { cycle: 1 } },
      outputData: { deliverable: { state: 'invalid', reasons: ['malformed review'] } },
    });
    const gate = gateStep({
      config: {
        producerActivityType: 'design',
        validatorActivityTypes: ['design_review_l2'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = snapshot({
      workflowDefinition: definition([gate]),
      crActivityRecords: [rejected],
      activities: [{ activityType: 'design_review_l2', displayName: 'Design Review L2' }],
    });
    expect(deriveGateSummary(snap, rejected)?.validators).toEqual([
      {
        activityType: 'design_review_l2',
        label: 'L2',
        verdictLabel: 'rejected',
        tone: 'text-destructive',
        severity: 'blocking',
        nodeId: GATE_NODE_ID,
      },
    ]);
  });

  it('scopes a phase-level gate to that phase’s own records, and returns null for an unknown phase', () => {
    const validator = record({
      id: 'rec-phase-v',
      phaseId: 'phase-1',
      activityType: 'code_review_l1',
      inputData: { parameters: { cycle: 1 } },
      outputData: { payload: { verdict: 'approve' } },
    });
    const gate = gateStep({
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l1'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = snapshot({
      phaseWorkflowDefinition: definition([gate]),
      phases: [{ phase: phase({ id: 'phase-1' }), activityRecords: [validator] }],
      activities: [{ activityType: 'code_review_l1', displayName: 'Code Review L1' }],
    });
    expect(deriveGateSummary(snap, validator)).toEqual({
      cycle: 1,
      maxCycles: 3,
      budget: {
        physicalCycle: 1,
        reviewRounds: 1,
        roundAllowance: 3,
        baseRoundAllowance: 3,
        checkFailures: 0,
        checkAllowance: 5,
      },
      override: null,
      validators: [
        {
          activityType: 'code_review_l1',
          label: 'L1',
          verdictLabel: 'approved',
          tone: 'text-success',
          severity: 'pass',
          nodeId: phaseStepNodeId('phase-1', GATE_NODE_ID),
        },
      ],
    });

    const orphanRecord = record({ ...validator, phaseId: 'phase-missing' });
    expect(deriveGateSummary(snap, orphanRecord)).toBeNull();
  });
});

// pipeline-efficiency #8 — a concern lens the design gate left out because
// the change did not need it (`lenses-by-change`) is owed nothing: one quiet
// word among the verdicts, the reason on its own row in the rail.
describe('deriveGateSummary — a concern lens the change did not need', () => {
  it('reads "not needed", neutral, not "no result"', () => {
    const gate = gateStep({
      config: {
        producerActivityType: 'solution_architect',
        validatorActivityTypes: ['design_review_l2', 'design_review_cost'],
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const level = record({
      id: 'rec-l2',
      activityType: 'design_review_l2',
      inputData: {
        parameters: {
          cycle: 1,
          assuranceLevel: 2,
          skippedLenses: [{ activityType: 'design_review_cost', reason: 'nothing metered' }],
        },
      },
      outputData: { payload: { verdict: 'approve' } },
    });
    const summary = deriveGateSummary(
      snapshot({ workflowDefinition: definition([gate]), crActivityRecords: [level] }),
      level,
    );
    const cost = summary?.validators.find((v) => v.activityType === 'design_review_cost');
    expect(cost?.verdictLabel).toBe('not needed');
    expect(cost?.severity).toBe('neutral');
    expect(cost?.tone).toBe('text-muted-foreground');
  });
});

const verdicts = (snap: Parameters<typeof deriveGateSummary>[0], of: ReturnType<typeof record>) =>
  deriveGateSummary(snap, of)?.validators.map((v) => [v.verdictLabel, v.tone, v.severity]);

describe('deriveGateSummary — a review and its fix', () => {
  it('a fix is corrected by the reviewer, neither a pass nor a block', () => {
    expect(verdicts(codeFixSnapshot(), fixingReview())).toEqual([
      ['approved', 'text-success', 'pass'],
      ['corrected by the reviewer', 'text-muted-foreground', 'neutral'],
    ]);
  });

  it('beside a published fix: the verification of its tree and the fresh approval', () => {
    const approved = [
      ['approved', 'text-success', 'pass'],
      ['approved', 'text-success', 'pass'],
    ];
    expect(verdicts(codeFixSnapshot(), publishedFix())).toEqual(approved);
    expect(verdicts(codeFixSnapshot(), independentApproval())).toEqual(approved);
  });

  it('a handoff verdict still blocks', () => {
    expect(verdicts(handoffSnapshot(), handoffReview())?.at(1)).toEqual([
      'revision requested',
      'text-warning',
      'blocking',
    ]);
  });

  it('says the same for a corrected design', () => {
    expect(verdicts(reviewAndFixSnapshot(), reviewOne())).toEqual([
      ['corrected by the reviewer', 'text-muted-foreground', 'neutral'],
    ]);
  });
});
