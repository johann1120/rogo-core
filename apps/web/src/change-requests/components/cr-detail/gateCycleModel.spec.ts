// `gateCycleModel` is pure — the stages of one gate cycle, in the order they happened, from the
// snapshot. `GateCycleView.spec.tsx` covers what the tab shows.

import { describe, expect, it } from 'vitest';

import {
  definition,
  gateBudget,
  gateExhaustion,
  gateStep,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { phaseStepNodeId } from '../WorkflowGraph/stepMeta';
import {
  designGate,
  designOne,
  designTwo,
  GATE_ID,
  gateSnapshot,
  JUDGE_SENTENCE,
  L3,
  LAST_REJECTION,
  l3One,
  m2,
  OBLIGATION,
  PRODUCER,
  SECURITY,
  securityOne,
  securityRerun,
} from './__fixtures__/gateCycle';
import { deriveGateSummary } from './deriveGateSummary';
import {
  deriveGateCycle,
  type GateCycleModel,
  gateOfStep,
  gatesWithCycles,
  resolvePick,
  roundFailedListFor,
} from './gateCycleModel';
import {
  codeFixSnapshot,
  fixingReview,
  handoffSnapshot,
  phaseSnapshot,
  verified,
} from './review/__fixtures__/developerReviewAndFix';
import { reviewAndFixSnapshot } from './review/__fixtures__/reviewAndFix';

function cycleOf(snap = gateSnapshot(), cycle = 1): GateCycleModel {
  const gate = gatesWithCycles(snap)[0];
  if (gate === undefined) throw new Error('no gate');
  const model = deriveGateCycle(snap, gate, cycle);
  if (model === null) throw new Error('no model');
  return model;
}

// A phase's code review at cycle 1.
function codeReview(phaseId: string) {
  return record({
    id: `rec-review-${phaseId}`,
    phaseId,
    activityType: 'code_review_l2',
    inputData: { parameters: { cycle: 1 } },
  });
}

describe('gatesWithCycles', () => {
  it('keeps different granted allowances on gates with the same step ID in two phases', () => {
    const codeGate = gateStep({
      id: 'shared-code-gate',
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l2'],
        maxCycles: 5,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const first = codeReview('phase-first');
    const second = codeReview('phase-second');
    const snap = snapshot({
      phaseWorkflowDefinition: definition([codeGate]),
      phases: [
        { phase: phase({ id: 'phase-first', phaseNumber: 1 }), activityRecords: [first] },
        { phase: phase({ id: 'phase-second', phaseNumber: 2 }), activityRecords: [second] },
      ],
      gateBudgets: [
        gateBudget({
          stepId: codeGate.id,
          stepKey: `phase:phase-first/${codeGate.id}`,
          maxCycles: 6,
        }),
        gateBudget({
          stepId: codeGate.id,
          stepKey: `phase:phase-second/${codeGate.id}`,
          maxCycles: 9,
        }),
      ],
    });
    for (const [phaseId, reviewer, allowance] of [
      ['phase-first', first, 6],
      ['phase-second', second, 9],
    ] as const) {
      const gate = gatesWithCycles(snap).find((candidate) => candidate.phaseId === phaseId);
      if (gate === undefined) throw new Error('missing phase gate');
      expect(deriveGateCycle(snap, gate, 1)?.maxCycles).toBe(allowance);
      expect(deriveGateSummary(snap, reviewer)?.maxCycles).toBe(allowance);
    }
  });

  it('is empty before any gate ran — the tab is not shown', () => {
    expect(gatesWithCycles(snapshot({ workflowDefinition: definition([designGate]) }))).toEqual([]);
    // The producer's first run carries no cycle: nothing is stamped yet.
    const designOnly = snapshot({
      workflowDefinition: definition([designGate]),
      crActivityRecords: [record({ activityType: PRODUCER })],
    });
    expect(gatesWithCycles(designOnly)).toEqual([]);
  });

  it('lists the CR gates first, then each phase gate, phase by phase, with the cycles run', () => {
    const codeGate = gateStep({
      id: 'step-code-gate',
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['code_review_l2'],
        maxCycles: 2,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = gateSnapshot({
      phaseWorkflowDefinition: definition([codeGate]),
      phases: [
        { phase: phase({ id: 'ph2', phaseNumber: 2 }), activityRecords: [codeReview('ph2')] },
        { phase: phase({ id: 'ph1', phaseNumber: 1 }), activityRecords: [codeReview('ph1')] },
      ],
    });
    const gates = gatesWithCycles(snap);
    expect(gates.map((g) => [g.key, g.label, g.cycles])).toEqual([
      [GATE_ID, 'Design gate', 2],
      [phaseStepNodeId('ph1', 'step-code-gate'), 'Phase 1 · developer gate', 1],
      [phaseStepNodeId('ph2', 'step-code-gate'), 'Phase 2 · developer gate', 1],
    ]);
    expect(gateOfStep(gates, 'code_review_l2', 'ph2')?.key).toBe(
      phaseStepNodeId('ph2', 'step-code-gate'),
    );
    expect(gateOfStep(gates, PRODUCER, null)?.key).toBe(GATE_ID);
    expect(gateOfStep(gates, 'design_triage', null)).toBeNull();
    expect(gateOfStep(gates, null, null)).toBeNull();
  });
});

// The gate fixture with the first design's ledger replaced.
function withLedger(ledger: unknown) {
  const snap = gateSnapshot();
  return {
    ...snap,
    crActivityRecords: snap.crActivityRecords.map((r) =>
      r.id === designOne.id
        ? { ...r, outputData: { ...r.outputData, obligationLedger: ledger } }
        : r,
    ),
  };
}

describe('deriveGateCycle — a judge call names its obligation by title', () => {
  // The doer's ledger as stored since obligations carry a title: a labelled rule, titled.
  const STAMPED = {
    digest: 'feedfacefeedface',
    obligations: [
      {
        id: OBLIGATION,
        documentId: 'check.harness-change',
        n: 10,
        text: '**No compose service.** A harness ships in `harness-runtimes/`, never in compose.',
        title: 'No compose service',
        level: 'must',
        evidence: 'quote_line',
        digest: 'aaaaaaaa',
      },
    ],
  };

  it('takes the stamped title and splits the body off the label', () => {
    const call = cycleOf(withLedger(STAMPED)).doer.judgeRounds[0]?.results[0];
    expect(call).toMatchObject({
      obligationId: OBLIGATION,
      title: 'No compose service',
      body: 'A harness ships in `harness-runtimes/`, never in compose.',
    });
  });

  it('splits a record stored before titles from its text', () => {
    const unstamped = {
      ...STAMPED,
      obligations: STAMPED.obligations.map(({ title: _title, ...o }) => o),
    };
    const model = cycleOf(withLedger(unstamped));
    expect(model.doer.judgeRounds[0]?.results[0]).toMatchObject({
      title: 'No compose service',
      body: 'A harness ships in `harness-runtimes/`, never in compose.',
    });
  });

  it('has neither when the ledger does not carry the obligation', () => {
    const model = cycleOf(withLedger(null));
    expect(model.doer.judgeRounds[0]?.results[0]).toMatchObject({ title: null, body: null });
  });
});

describe('resolvePick', () => {
  const gates = gatesWithCycles(gateSnapshot());

  it('defaults to the gate that ran last, at its latest cycle', () => {
    expect(resolvePick(gates, null)).toMatchObject({ gate: { key: GATE_ID }, cycle: 2 });
  });

  it('keeps a pick that exists and drops a cycle that never ran', () => {
    expect(resolvePick(gates, { gateKey: GATE_ID, cycle: 1 })?.cycle).toBe(1);
    expect(resolvePick(gates, { gateKey: GATE_ID, cycle: 7 })?.cycle).toBe(2);
    expect(resolvePick([], null)).toBeNull();
  });
});

describe('deriveGateCycle — a cycle with refusals, a panel, an answer round and a re-run', () => {
  const model = cycleOf();

  // The doer link opens the step whose run it is (cr-assist-tool-limits 8.2): cycle 1's run is the
  // producer's own step, named by its `stepKey`; a run with none, or the gate's own, opens the gate.
  it('the doer link opens the producer step its stepKey names, else the gate', () => {
    expect(model.doer.nodeId).toBe(GATE_ID);
    const snap = gateSnapshot();
    const keyed = (stepKey: string) => ({
      ...snap,
      crActivityRecords: snap.crActivityRecords.map((r) =>
        r.id === 'rec-design-1' ? { ...r, inputData: { ...r.inputData, stepKey } } : r,
      ),
    });
    expect(cycleOf(keyed('default-cr-2--solution_architect/cycle-1')).doer.nodeId).toBe(
      'default-cr-2',
    );
    expect(cycleOf(keyed(`${GATE_ID}--solution_architect/cycle-1`)).doer.nodeId).toBe(GATE_ID);
  });

  it('reads the doer run and its in-session checks in order', () => {
    const { doer } = model;
    expect(doer.record?.id).toBe('rec-design-1');
    expect(doer.title).toBe('Solution Architect');
    expect(doer.model).toBe('claude-sonnet-5-5');
    expect(doer.duration).toBe('41m');
    expect(doer.outcome).toBe('passed');
    expect(doer.refusals).toEqual([
      {
        n: 1,
        kind: 'gate',
        codes: ['citation_line_out_of_range', 'quote_line_mismatch'],
        issues: [],
        text: null,
      },
      {
        n: 2,
        kind: 'schema',
        codes: ['too_big'],
        issues: [{ path: 'documentConformance.0.items.9.locator', code: 'too_big' }],
        text: LAST_REJECTION,
      },
    ]);
    expect(doer.readyChecks).toEqual([
      { issuedAt: '2026-10-16T10:00:30Z', asked: 3, must: 1, changed: 1 },
    ]);
    expect(doer.judgeRounds.map((r) => [r.round, r.calls, r.results.length])).toEqual([
      [1, 2, 2],
      [2, 1, 1],
    ]);
    expect(doer.judgeRounds[0]?.results[0]).toMatchObject({
      obligationId: OBLIGATION,
      level: 'must',
      // The fixture's ledger carries no stamped title: it is split from the text, and the
      // unlabelled one-sentence rule is its own body.
      title: 'A harness adds no compose service',
      body: 'A harness adds no compose service.',
      result: 'contradicts',
      sentence: JUDGE_SENTENCE,
      resolution: 'fixed',
    });
    // A supporting call is no finding.
    expect(doer.judgeRounds[0]?.results[1]?.resolution).toBeNull();
    // The fixture records no `submitAttempts`, and the ready turn and the judge's rounds may each
    // have led to a resubmit: the accepted submit's number is not known, so none is given.
    expect(doer.accepted).toBe(true);
    expect(doer.acceptedSubmit).toBeNull();
    expect(doer.submits).toMatchObject({ delivered: true, attempts: null, refused: 2 });
  });

  it('lists each validator with its first verdict — a panel with its members and overrules', () => {
    const [l3, security] = model.validators.entries;
    expect(l3).toMatchObject({ activityType: L3, nodeId: GATE_ID, record: { id: l3One.id } });
    expect(l3?.verdict.label).toBe('revision requested');
    expect(l3?.panel?.members.map((m) => [m.key, m.verdict.label])).toEqual([
      ['m1', 'approved'],
      ['m2', 'revision requested'],
    ]);
    expect(l3?.panel?.members[1]?.selection).toEqual({
      activityType: L3,
      phaseId: null,
      memberRecordId: m2.id,
    });
    expect(l3?.panel?.consolidator?.verdict.label).toBe('revision requested');
    expect(l3?.panel?.overruledDisputes).toBe(1);
    // Its re-run replaced it: the first verdict was provisional.
    expect(security).toMatchObject({ record: { id: securityOne.id }, provisional: false });
    expect(security?.verdict.label).toBe('approved (provisional)');
  });

  it('reads the answer round and the re-run that names the verdict it replaces', () => {
    expect(model.answers).toMatchObject({
      record: { id: 'rec-answers-1' },
      questions: 2,
      answered: 2,
      askers: ['Design Review — Security'],
      outcome: 'passed',
    });
    expect(
      model.reruns.entries.map((e) => [e.activityType, e.record?.id, e.verdict.label]),
    ).toEqual([[SECURITY, securityRerun.id, 'revision requested']]);
  });

  it('decides revise → the next cycle, and the re-runs held the gate', () => {
    expect(model.decision).toMatchObject({
      decision: 'revise',
      nextCycle: 2,
      disputes: 2,
      disputedObligations: 1,
    });
    expect(model.deciding).toEqual({ stage: 'reruns', tone: 'warning' });
  });

  it('counts what an operator asks first', () => {
    expect(model.maxCycles).toBe(3);
    expect(model.counts).toEqual({
      refusedSubmits: 2,
      reviewerRefusedSubmits: 0,
      judged: 2,
      fixed: 1,
      answered: 0,
      // No call carried from a base: this run is no revise.
      carried: 0,
      disputes: 2,
      // The security lens's first verdict confirmed with no reason, but its re-run stands.
      reasonlessConfirms: 0,
    });
  });
});

// The fixture's cycle 1 with `over` on the doer's record.
function withDoer(over: Partial<ActivityRecordRow>): GateCycleModel {
  const snap = gateSnapshot();
  snap.crActivityRecords = snap.crActivityRecords.map((r) =>
    r.id === designOne.id ? { ...r, ...over } : r,
  );
  return cycleOf(snap, 1);
}

describe('deriveGateCycle — submits', () => {
  it('numbers the accepted submit by the run’s count of its submits, not the refusals + 1', () => {
    const { doer } = withDoer({ submitAttempts: 5 });
    expect(doer.acceptedSubmit).toBe(5);
    // Two refused, the accepted one last, and two made after a check.
    expect(doer.submits).toEqual({
      delivered: true,
      accepted: 5,
      attempts: 5,
      refused: 2,
      afterCheck: 2,
    });
  });

  it('with no count, gives refusals + 1 only while no check can have led to a resubmit', () => {
    const plain = withDoer({ outputData: { shape: 'structured', payload: {} } });
    expect(plain.doer.readyChecks).toEqual([]);
    expect(plain.doer.judgeRounds).toEqual([]);
    expect(plain.doer.acceptedSubmit).toBe(3);
    // A count fewer than the refusals it includes is not believed.
    expect(withDoer({ submitAttempts: 1 }).doer.acceptedSubmit).toBeNull();
  });

  it('lists a reviewer’s and a panel member’s refused submits, and the header counts them all', () => {
    const refusal = {
      kind: 'gate' as const,
      issues: [],
      codes: ['attestation_confirm_reason_missing'],
      obligationIds: [OBLIGATION],
    };
    const snap = gateSnapshot();
    snap.crActivityRecords = snap.crActivityRecords.map((r) => {
      if (r.id === securityOne.id) {
        return {
          ...r,
          submitRejections: [refusal],
          lastRejection: 'give a reason',
          submitAttempts: 2,
        };
      }
      if (r.id === m2.id) return { ...r, submitRejections: [refusal, refusal], submitAttempts: 3 };
      return r;
    });
    const model = cycleOf(snap, 1);
    const [l3, security] = model.validators.entries;
    expect(security?.refusals).toEqual([
      {
        n: 1,
        kind: 'gate',
        codes: ['attestation_confirm_reason_missing'],
        issues: [],
        text: 'give a reason',
      },
    ]);
    expect(security?.submits.accepted).toBe(2);
    expect(l3?.refusals).toEqual([]);
    expect(l3?.panel?.members.map((m) => [m.key, m.refusals.length, m.submits.accepted])).toEqual([
      // m1 records no count and went through no check: its one submit was the accepted one.
      ['m1', 0, 1],
      ['m2', 2, 3],
    ]);
    // The doer's two, the security lens's one, m2's two.
    expect(model.counts).toMatchObject({ refusedSubmits: 5, reviewerRefusedSubmits: 3 });
  });
});

describe('deriveGateCycle — other cycles', () => {
  it('cycle 2: the stamped doer run, no answer round, no re-runs, approved, nothing highlighted', () => {
    const model = cycleOf(gateSnapshot(), 2);
    expect(model.doer.record?.id).toBe('rec-design-2');
    expect(model.validators.entries.map((e) => e.verdict.label)).toEqual(['approved', 'approved']);
    expect(model.answers).toMatchObject({ record: null, outcome: 'none' });
    expect(model.reruns.entries).toEqual([]);
    expect(model.decision.decision).toBe('approved');
    expect(model.deciding).toBeNull();
  });

  it('keeps the approved second cycle after a later design correction reopens the gate', () => {
    const snap = gateSnapshot({
      crActivityRecords: [
        ...gateSnapshot().crActivityRecords.map((entry) =>
          entry.id === 'rec-l3-2' || entry.id === 'rec-security-2'
            ? { ...entry, outputData: { ...entry.outputData, failedList: [] } }
            : entry,
        ),
        record({
          id: 'rec-design-correction',
          activityType: PRODUCER,
          inputData: {
            parameters: { cycle: 1 },
            failedList: [
              {
                source: 'reviewer',
                reviewer: 'plan_review_l3',
                producer: PRODUCER,
                obligationId: OBLIGATION,
                reason: 'The plan review requires a further design correction.',
              },
            ],
            designCorrection: {
              operationKey: 'plan-review-correction',
              base: {
                stepKey: 'cr/design-producer',
                activityType: PRODUCER,
                recordId: 'rec-design-2',
                payloadDigest: 'accepted-payload',
                ledgerDigest: 'accepted-ledger',
              },
            },
          },
        }),
        ...[L3, SECURITY].map((activityType) =>
          record({
            id: `rec-correction-review-${activityType}`,
            activityType,
            inputData: { parameters: { cycle: 3 } },
            outputData: { decision: 'approved' },
          }),
        ),
      ],
    });
    const current = snap.projection.state.gates[`cr/${GATE_ID}`];
    if (current === undefined) throw new Error('missing current gate');
    snap.projection.state.designCorrection = {
      ref: { kind: 'record_bundle', id: 'correction-batch' },
      stage: 'reopened',
      generation: 0,
      executionEpoch: 0,
      originGateKey: 'cr/plan-review',
      targetKeys: ['cr/design-producer'],
      progress: {
        'cr/design-producer': {
          stage: 'resolved',
          reviewGateKey: `cr/${GATE_ID}`,
          minimumReviewCycle: 3,
          deliveryRef: { kind: 'activity_record', id: 'rec-design-correction' },
          reviewRefs: [L3, SECURITY].map((activityType) => ({
            kind: 'activity_record',
            id: `rec-correction-review-${activityType}`,
          })),
        },
      },
    };
    expect(gatesWithCycles(snap)[0]?.cycles).toBe(3);
    expect(cycleOf(snap, 1).doer.record?.id).toBe('rec-design-1');
    expect(cycleOf(snap, 2).doer.record?.id).toBe('rec-design-2');
    expect(cycleOf(snap, 3).doer.record?.id).toBe('rec-design-correction');
    expect(cycleOf(snap, 1).decision).toMatchObject({ decision: 'revise', nextCycle: 2 });
    expect(cycleOf(snap, 2).decision).toMatchObject({ decision: 'approved', nextCycle: null });
    expect(cycleOf(snap, 2).validators.entries.map((entry) => entry.verdict.label)).toEqual([
      'approved',
      'approved',
    ]);
    expect(cycleOf(snap, 2).deciding).toBeNull();
    expect(cycleOf(snap, 2).failedList).toEqual({ from: 'reviewers', entries: [] });
    expect(roundFailedListFor(designTwo, snap)).toEqual({ from: 'reviewers', entries: [] });
    expect(cycleOf(snap, 3).decision.decision).toBe('approved');

    const progress = snap.projection.state.designCorrection.progress?.['cr/design-producer'];
    if (progress === undefined) throw new Error('missing correction progress');
    progress.deliveryRef = { kind: 'activity_record', id: 'missing-delivery' };
    expect(cycleOf(snap, 3).doer.record).toBeNull();
    progress.deliveryRef = { kind: 'activity_record', id: 'rec-l3-2' };
    expect(cycleOf(snap, 3).doer.record).toBeNull();
    delete snap.projection.state.designCorrection;
    expect(cycleOf(snap, 3).doer.record).toBeNull();
    expect(cycleOf(snap, 1).doer.record?.id).toBe('rec-design-1');
  });

  it('keeps a historical failed local check as revise without charging a reviewer round', () => {
    const checkGate = gateStep({
      id: 'step-check-gate',
      config: {
        producerActivityType: 'developer',
        validatorActivityTypes: ['local_verification', 'code_review_l2'],
        maxCycles: 5,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = snapshot({
      workflowDefinition: definition([checkGate]),
      crActivityRecords: [
        record({
          activityType: 'local_verification',
          inputData: {
            parameters: {
              cycle: 1,
              gateBudget: {
                physicalCycle: 1,
                reviewRounds: 0,
                roundAllowance: 5,
                baseRoundAllowance: 5,
                checkFailures: 0,
                checkAllowance: 5,
              },
            },
          },
          outputData: { shape: 'system_result', decision: 'rejected' },
        }),
        ...['local_verification', 'code_review_l2'].map((activityType) =>
          record({
            id: `rec-passing-${activityType}`,
            activityType,
            inputData: { parameters: { cycle: 2 } },
            outputData: { decision: 'approved' },
          }),
        ),
      ],
    });
    const model = cycleOf(snap, 1);
    expect(model.budget?.reviewRounds).toBe(0);
    expect(model.validators.entries.map((entry) => entry.verdict.label)).toEqual([
      'revision requested',
      'not run — checks failed',
    ]);
    expect(model.decision).toMatchObject({ decision: 'revise', nextCycle: 2 });
  });

  it.each([
    false,
    true,
  ])('keeps the current canonical open gate in progress with partial approval: %s', (partial) => {
    const snap = gateSnapshot({
      crActivityRecords: gateSnapshot().crActivityRecords.filter(
        (entry) => !partial || entry.id !== 'rec-security-2',
      ),
    });
    const current = snap.projection.state.gates[`cr/${GATE_ID}`];
    if (current === undefined) throw new Error('missing current gate');
    current.outcome = 'open';
    current.at = 'validators';
    expect(cycleOf(snap, 2).decision).toMatchObject({
      decision: 'in_progress',
      nextCycle: null,
    });
  });

  it('a validator still to re-run with its answers is in progress, not a decision', () => {
    const snap = gateSnapshot(
      {
        crActivityRecords: gateSnapshot({}, 1).crActivityRecords.filter((r) => r !== securityRerun),
      },
      1,
    );
    const current = snap.projection.state.gates[`cr/${GATE_ID}`];
    if (current === undefined) throw new Error('missing current gate');
    current.at = 'validators';
    const model = cycleOf(snap, 1);
    expect(model.validators.entries[1]?.provisional).toBe(true);
    expect(model.decision.decision).toBe('in_progress');
    expect(model.deciding).toBeNull();
  });

  it('a confirm with no reason that stands is counted', () => {
    const silent = record({
      id: 'rec-security-silent',
      activityType: SECURITY,
      inputData: { parameters: { cycle: 2 } },
      outputData: {
        payload: { verdict: 'approve' },
        upstreamConformance: [
          {
            documentId: 'd',
            obligationId: OBLIGATION,
            activityType: PRODUCER,
            assessment: 'confirmed',
          },
        ],
      },
    });
    const snap = gateSnapshot();
    snap.crActivityRecords.push(silent);
    expect(cycleOf(snap, 2).counts.reasonlessConfirms).toBe(1);
  });

  it('the last cycle sent back with no budget left is exhausted, and its stage reads destructive', () => {
    const snap = gateSnapshot(
      {
        gateBudgets: [gateBudget({ stepId: GATE_ID, stepKey: `cr/${GATE_ID}`, maxCycles: 1 })],
        gateExhaustions: [gateExhaustion({ producer: PRODUCER, passed: false })],
      },
      1,
    );
    const model = cycleOf(snap, 1);
    expect(model.maxCycles).toBe(1);
    expect(model.decision.decision).toBe('exhausted');
    expect(model.deciding).toEqual({ stage: 'reruns', tone: 'destructive' });
  });

  it('a gate whose producer is its own reviewer has no separate doer run', () => {
    const finalGate = gateStep({
      id: 'step-final',
      config: {
        producerActivityType: 'cr_reviewer',
        validatorActivityTypes: ['cr_reviewer'],
        maxCycles: 1,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      },
    });
    const snap = snapshot({
      workflowDefinition: definition([finalGate]),
      crActivityRecords: [
        record({
          activityType: 'cr_reviewer',
          inputData: { parameters: { cycle: 1 } },
          outputData: { decision: 'approved' },
        }),
      ],
    });
    const model = cycleOf(snap, 1);
    expect(model.doer).toMatchObject({ producerReviews: true, record: null });
    expect(model.validators.entries).toHaveLength(1);
    expect(model.decision.decision).toBe('approved');
  });
});

describe('deriveGateCycle — a review and its fix', () => {
  it('a fix: the reviewer fixed it, and the next cycle is a fresh review', () => {
    const model = cycleOf(codeFixSnapshot(), 1);
    expect(model.decision).toMatchObject({ decision: 'corrected', outcome: 'open', nextCycle: 2 });
    expect(model.deciding).toBeNull();
    expect(model.failedList).toBeNull();
    expect(model.validators.entries.map((e) => [e.verdict.label, e.verdict.severity])).toEqual([
      ['approved', 'pass'],
      ['corrected by the reviewer', 'neutral'],
    ]);
  });

  it('its publication and the independent approval close the gate', () => {
    const model = cycleOf(codeFixSnapshot(), 2);
    expect(model.doer.record?.id).toBe('dev-2');
    expect(model.decision).toMatchObject({ decision: 'approved', nextCycle: null });
  });

  it('a handoff still sends the work back to the developer', () => {
    const model = cycleOf(handoffSnapshot(), 1);
    expect(model.decision).toMatchObject({ decision: 'revise', outcome: 'blocking' });
    expect(model.deciding).toEqual({ stage: 'validators', tone: 'warning' });
  });

  it('a gate out of rounds on a fix is exhausted, not corrected', () => {
    const snap = phaseSnapshot([[verified(1), fixingReview()]], {
      gateExhaustions: [
        gateExhaustion({
          producer: 'developer',
          phaseId: 'phase-1',
          passed: true,
        }),
      ],
    });
    expect(cycleOf(snap, 1).decision.decision).toBe('exhausted');
  });

  it('says the same for a corrected design', () => {
    expect(cycleOf(reviewAndFixSnapshot(), 1).decision.decision).toBe('corrected');
  });
});
