/* eslint-disable security/detect-object-injection -- Fixtures address canonical step-key JSON maps using local constants. */
import {
  CR_PARK_KINDS,
  CR_STATE_MAX_BYTES,
  type CrEvidenceRef,
  type CrProgressGate,
  type CrProgressPark,
  type CrProgressState,
  type CrProgressStep,
  type CrStateInput,
  crProgressStateSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  acceptInput,
  assertCrState,
  CrStateInvariantError,
  CrStateSizeError,
  clearFor,
  createCrState,
  createDraftState,
  crStateBytes,
  currentStepKey,
  mutateCrState,
  pipelineOf,
  statusOf,
} from '../../../src/change-requests/core/state/index.js';

const DESIGN = 'cr/design';
const REVIEW = 'cr/review';
const PHASES = 'cr/phases';
const FINAL = 'cr/final';
const P1 = 'phase:p1/develop';
const G1 = 'phase:p1/review';
const P2 = 'phase:p2/develop';
const G2 = 'phase:p2/review';
function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('missing fixture value');
  return value;
}

const AT = '2026-10-23T12:00:00.000Z';
const ref = (id: string, kind: CrEvidenceRef['kind'] = 'activity_record'): CrEvidenceRef => ({
  kind,
  id,
});

function step(
  index: number,
  kind: CrProgressStep['kind'] = 'activity',
  statusOnEntry: CrProgressStep['statusOnEntry'] = 'design',
): CrProgressStep {
  return {
    stepIndex: index,
    kind,
    statusOnEntry,
    activityType: kind === 'activity' ? 'developer' : null,
    status: 'success',
    cycle: 2,
    assuranceLevel: 3,
    assurancePinned: true,
    oneWayDoor: true,
  };
}
function gate(cycle = 2): CrProgressGate {
  return {
    cycle,
    at: 'validators',
    reviewRounds: cycle,
    checkFailures: 3,
    roundAllowance: 5,
    checkAllowance: 5,
    decisions: { reviewer: { recordId: 'reviewed', verdict: 'rejected', status: 'success' } },
    failedListRef: ref('failed-list-1', 'failed_list'),
    escalationPublished: true,
    mustFixOutstanding: true,
    noVerdictRef: ref('no-verdict-1'),
    producerPanelSeats: [{ key: 'member-1', agentId: 'agent-1', recordId: 'member-record' }],
    outcome: 'open',
    overrideRef: null,
  };
}
function fixture(cycle = 2): CrProgressState {
  const state = createCrState({
    crId: 'cr-1',
    correlationId: 'corr-1',
    definitionHash: 'frozen-definition',
  });
  state.steps = {
    [DESIGN]: step(10),
    [REVIEW]: step(20, 'gate_cycle', 'design_review'),
    [PHASES]: step(30, 'child_workflow', 'implementation'),
    [FINAL]: step(40, 'activity', 'final_review'),
    [P1]: step(3, 'activity', 'implementation'),
    [G1]: step(9, 'gate_cycle', 'implementation'),
    [P2]: step(3, 'activity', 'implementation'),
    [G2]: step(9, 'gate_cycle', 'implementation'),
  };
  required(state.steps[REVIEW]).cycle = cycle;
  state.gates = { [REVIEW]: gate(cycle), [G1]: gate(), [G2]: gate() };
  state.position = {
    crStepKey: REVIEW,
    crStepIndex: 20,
    phaseId: null,
    phaseIndex: -1,
    phaseStepKey: null,
    phaseStepIndex: -1,
    activityType: 'reviewer',
    cycle,
    gateAt: 'validators',
  };
  state.phases = [
    { id: 'p1', number: 1, name: 'First', description: null, status: 'completed' },
    { id: 'p2', number: 2, name: 'Second', description: null, status: 'completed' },
  ];
  state.counters = Object.fromEntries(
    Object.keys(state.steps).map((key) => [
      key,
      { continuations: 2, interruptResumes: 1, retries: 3 },
    ]),
  );
  state.panels = {
    'review-cycle-2': {
      stepKey: REVIEW,
      cycle,
      seats: [{ key: 'member-1', agentId: 'agent-1', recordId: 'member-record' }],
    },
    'phase-cycle-2': {
      stepKey: G2,
      cycle: 2,
      seats: [{ key: 'member-2', agentId: 'agent-2', recordId: 'member-record-2' }],
    },
  };
  state.control.stop = {
    at: REVIEW,
    passed: true,
    epoch: 8,
    releaseRef: ref('old-release', 'control'),
  };
  state.delivery.pr = { url: 'https://example.test/pull/7', number: 7 };
  assertCrState(state);
  return state;
}

function parked(kind: CrProgressPark['kind'], cycle = 2): CrProgressState {
  const state = fixture(cycle);
  const sources = new Map<CrProgressPark['kind'], CrEvidenceRef['kind']>([
    ['ask_wait', 'ask'],
    ['stepped_in', 'step_in'],
    ['verdict_wait', 'ticket'],
  ]);
  const releases = new Map<CrProgressPark['kind'], CrStateInput['kind']>([
    ['ask_wait', 'ask_answer'],
    ['stepped_in', 'carry_on'],
    ['verdict_wait', 'verdict'],
    ['stop_point', 'stop_release'],
    ['preview_wait', 'preview_available'],
    ['exhausted', 'grant_rounds'],
  ]);
  const sourceKind = sources.get(kind) ?? 'control';
  const release = releases.get(kind) ?? 'resume';
  state.park = {
    id: 'park-1',
    kind,
    cause: { kind: 'system', code: kind },
    reasonRef: ref('failure'),
    stepKey: REVIEW,
    cycle,
    since: AT,
    allowedInputs: [release, 'override', 'redo', 'cancel'],
    sourceRef: ref('source-1', sourceKind),
    ...(kind === 'exhausted' ? { exhaustedBudget: 'review' as const } : {}),
  };
  if (kind === 'exhausted') {
    required(state.gates[REVIEW]).at = 'exhausted';
    required(state.gates[REVIEW]).outcome = 'exhausted';
    required(state.gates[REVIEW]).exhaustedBudget = 'review';
    required(state.gates[REVIEW]).exhaustedResumeAt = 'validators';
    state.position.gateAt = 'exhausted';
  }
  assertCrState(state);
  return state;
}

function input(
  state: CrProgressState,
  kind: CrStateInput['kind'] = 'resume',
  id = 'input-1',
): CrStateInput {
  const base = {
    id,
    source: ref(id, 'control'),
    generation: state.generation,
    parkId: state.park?.id ?? null,
    position: { stepKey: currentStepKey(state), cycle: state.position.cycle, seq: state.seq },
  };
  switch (kind) {
    case 'decide_finding': {
      return {
        ...base,
        kind,
        by: 'ada',
        findingId: 'finding:review:A',
        deliveryRecordId: 'delivery',
        decision: 'accept_dispute',
        reason: 'The host is covered.',
      };
    }
    case 'grant_rounds': {
      return { ...base, kind, budget: 'review', rounds: 1 };
    }
    case 'override': {
      return { ...base, kind, by: 'person-1', reasonRef: ref('override-reason', 'control') };
    }
    case 'verdict': {
      return {
        ...base,
        kind,
        source: ref('source-1', 'ticket'),
        activityType: 'reviewer',
        outcome: 'approved',
      };
    }
    case 'ask_answer': {
      return { ...base, kind, source: ref('source-1', 'ask'), askId: 'source-1' };
    }
    case 'carry_on': {
      return { ...base, kind, source: ref('source-1', 'step_in'), stepInId: 'source-1' };
    }
    case 'redo': {
      return { ...base, kind, targetStepKey: DESIGN, requestId: 'redo-1' };
    }
    case 'stop_release': {
      return { ...base, kind, epoch: state.control.stop.epoch };
    }
    case 'session_cap': {
      return { ...base, kind, activityType: 'reviewer', sessionId: 'session-1', reason: 'budget' };
    }
    case 'step_in': {
      return { ...base, kind, stepInId: 'step-in-1' };
    }
    default: {
      return { ...base, kind };
    }
  }
}

function enqueue(state: CrProgressState, next: CrStateInput): CrProgressState {
  const accepted = acceptInput(state, next);
  expect(accepted.receipt.accepted).toBe(true);
  return accepted.state;
}

const PARK_ROUNDS = CR_PARK_KINDS.flatMap((kind) => [1, 2, 3].map((cycle) => ({ kind, cycle })));

it('fences a single finding answer through acceptance, restore and release without approving or spending a round', () => {
  const state = parked('gate_blocked');
  const gate = required(state.gates[REVIEW]);
  gate.findingProtocol = 2;
  required(state.steps[DESIGN]).deliveryRecordRef = ref('delivery');
  const park = required(state.park);
  park.allowedInputs = ['decide_finding', 'override', 'redo'];
  park.finding = {
    findingId: 'finding:review:A',
    deliveryRecordId: 'delivery',
    obligationId: 'rule#1',
    problem: 'Missing host coverage',
    toHold: 'Exercise a host-only key',
    status: 'disputed',
    response: 'Already covered',
    reviewerReason: 'Only the item is covered',
  };
  const answer = input(state, 'decide_finding');
  if (answer.kind !== 'decide_finding') throw new Error('expected a finding decision');
  for (const stale of [
    { generation: 99 },
    { parkId: 'retired' },
    { findingId: 'finding:review:B' },
    { deliveryRecordId: 'retired' },
    { source: ref('other') },
  ])
    expect(acceptInput(state, { ...answer, ...stale }).receipt.accepted).toBe(false);
  park.finding.status = 'blocked';
  expect(acceptInput(state, answer).receipt.accepted).toBe(false);
  expect(acceptInput(state, { ...answer, decision: 'require_fix' }).receipt.accepted).toBe(true);
  park.finding.status = 'disputed';
  const accepted = crProgressStateSchema.parse(enqueue(state, answer));
  expect(acceptInput(accepted, input(accepted, 'override', 'conflict')).receipt.accepted).toBe(
    false,
  );
  expect(acceptInput(accepted, answer).state.inputs).toHaveLength(1);
  const clear = { kind: 'decide_finding' as const, inputId: answer.id };
  const released = clearFor(accepted, clear).state;
  expect(released.park).toBeNull();
  expect(released.gates[REVIEW]).toEqual({
    ...gate,
    findingDecision: {
      findingId: answer.findingId,
      deliveryRecordId: 'delivery',
      decision: answer.decision,
      reason: answer.reason,
    },
  });
  expect(() => clearFor(released, clear)).toThrow('not accepted');
  required(accepted.steps[DESIGN]).deliveryRecordRef = ref('changed');
  expect(() => clearFor(accepted, clear)).toThrow('no longer answers');
});

describe('CR state — every park preserves the same gate', () => {
  it.each(PARK_ROUNDS)('$kind in execution cycle $cycle', ({ kind, cycle }) => {
    const state = parked(kind, cycle);
    const release = input(state, required(required(state.park).allowedInputs[0]));
    const accepted = enqueue(state, release);
    const next = clearFor(accepted, {
      kind: release.kind === 'grant_rounds' ? 'grant_rounds' : 'resume',
      inputId: release.id,
    }).state;
    expect(next.park).toBeNull();
    expect(next.inputs).toEqual([]);
    expect(next.position).toEqual({
      ...state.position,
      ...(kind === 'exhausted' ? { gateAt: 'validators' } : {}),
    });
    expect(next.steps).toEqual(state.steps);
    expect(next.panels).toEqual(state.panels);
    expect(next.counters).toEqual(state.counters);
    const expected = {
      ...required(state.gates[REVIEW]),
      ...(kind === 'exhausted'
        ? {
            roundAllowance: 6,
            outcome: 'open',
            at: 'validators',
            exhaustedBudget: null,
            exhaustedResumeAt: null,
          }
        : {}),
    };
    expect(next.gates[REVIEW]).toEqual(expected);
    expect(next.seq).toBe(state.seq + 2);
    expect(crProgressStateSchema.safeParse(next).success).toBe(true);
  });

  it.each([
    'review',
    'checks',
  ] as const)('only an explicit grant increases the %s budget', (budget) => {
    const state = parked('exhausted');
    required(state.park).exhaustedBudget = budget;
    const refused = acceptInput(state, input(state));
    expect(refused.receipt).toMatchObject({
      accepted: false,
      reason: 'exhausted_requires_grant',
    });
    const grant = {
      ...input(refused.state, 'grant_rounds', 'grant-1'),
      budget,
      rounds: 2,
    } as CrStateInput;
    const next = clearFor(enqueue(refused.state, grant), {
      kind: 'grant_rounds',
      inputId: grant.id,
    }).state;
    expect(
      required(next.gates[REVIEW])[budget === 'review' ? 'roundAllowance' : 'checkAllowance'],
    ).toBe(7);
    expect(required(next.gates[REVIEW]).reviewRounds).toBe(2);
    expect(required(next.gates[REVIEW]).checkFailures).toBe(3);
    expect(next.position.cycle).toBe(2);
    expect(required(next.gates[REVIEW]).at).toBe('validators');
  });

  it('keeps override provenance and every gate fact', () => {
    const state = parked('exhausted');
    const override = input(state, 'override');
    const next = clearFor(enqueue(state, override), {
      kind: 'override',
      inputId: override.id,
    }).state;
    expect(next.gates[REVIEW]).toEqual({
      ...state.gates[REVIEW],
      outcome: 'overridden',
      at: 'done',
      overrideRef: override.source,
      exhaustedBudget: null,
      exhaustedResumeAt: null,
    });
    expect(next.counters).toEqual(state.counters);
    expect(next.position.cycle).toBe(2);
  });

  it('refuses a grant whose allowance sum overflows a safe integer', () => {
    const state = parked('exhausted');
    required(state.gates[REVIEW]).roundAllowance = Number.MAX_SAFE_INTEGER;
    const grant = input(state, 'grant_rounds');
    expect(() =>
      clearFor(enqueue(state, grant), { kind: 'grant_rounds', inputId: grant.id }),
    ).toThrow('safe integer bound');
  });

  it('pause and unpause keep an existing park actionable by its own input', () => {
    const state = parked('ask_wait');
    const pause = input(state, 'pause');
    const paused = clearFor(enqueue(state, pause), {
      kind: 'pause',
      inputId: pause.id,
      at: AT,
    }).state;
    expect(statusOf(paused)).toBe('paused');
    expect(paused.park).toEqual(state.park);
    expect(paused.control.pausedSince).toBe(AT);
    const unpause = input(paused, 'unpause');
    const resumed = clearFor(enqueue(paused, unpause), {
      kind: 'unpause',
      inputId: unpause.id,
    }).state;
    expect(statusOf(resumed)).toBe('blocked');
    expect(resumed.park).toEqual(state.park);
    expect(resumed.control.pausedSince).toBeNull();
  });

  it.each([
    'pause',
    'unpause',
  ] as const)('applies accepted %s after a concurrent verdict retires its park, while refusing a new stale request', (kind) => {
    const state = parked('verdict_wait');
    if (kind === 'unpause') {
      state.control.paused = true;
      state.control.pausedSince = AT;
    }
    const control = input(state, kind);
    const retired = mutateCrState(enqueue(state, control), (candidate) => {
      candidate.park = null;
    });
    expect(acceptInput(retired, input(state, kind, 'late-control')).receipt).toMatchObject({
      accepted: false,
      reason: 'park_mismatch',
    });
    const next = clearFor(
      retired,
      kind === 'pause' ? { kind, inputId: control.id, at: AT } : { kind, inputId: control.id },
    ).state;
    expect(next.control.paused).toBe(kind === 'pause');
    expect(next.inputs).toEqual([]);
  });
});

describe('CR input identity and provenance', () => {
  it.each([
    'generation',
    'park',
    'cycle',
    'position',
  ] as const)('refuses a stale %s token and records it once', (field) => {
    const state = parked('verdict_wait');
    const stale = input(state, 'verdict');
    if (field === 'generation') stale.generation += 1;
    if (field === 'park') stale.parkId = 'other-park';
    if (field === 'cycle') stale.position.cycle += 1;
    if (field === 'position') stale.position.stepKey = DESIGN;
    const result = acceptInput(state, stale);
    expect(result.receipt.accepted).toBe(false);
    expect(result.state.inputs).toEqual([]);
    expect(result.state.rejected).toHaveLength(1);
    expect(acceptInput(result.state, stale).state).toBe(result.state);
  });

  it.each([
    'verdict',
    'ask_answer',
    'carry_on',
  ] as const)('refuses %s from another source row', (kind) => {
    const parkKind =
      new Map<CrStateInput['kind'], CrProgressPark['kind']>([
        ['verdict', 'verdict_wait'],
        ['ask_answer', 'ask_wait'],
        ['carry_on', 'stepped_in'],
      ]).get(kind) ?? 'error';
    const state = parked(parkKind);
    const wrong = input(state, kind);
    wrong.source = ref('other-source', wrong.source.kind);
    expect(acceptInput(state, wrong).receipt).toMatchObject({
      accepted: false,
      reason: 'wrong_source',
    });
  });

  it('accepts each independently named parallel verdict source', () => {
    const state = parked('verdict_wait');
    required(state.park).sourceRefs = [ref('ticket-2', 'ticket')];
    const verdict = input(state, 'verdict');
    verdict.source = ref('ticket-2', 'ticket');
    expect(acceptInput(state, verdict).receipt.accepted).toBe(true);
  });

  it('accepts one identity once and uses durable dispositions after application', () => {
    const state = parked('error');
    const resume = input(state);
    const accepted = acceptInput(state, resume);
    expect(acceptInput(accepted.state, resume).state).toBe(accepted.state);
    const applied = clearFor(accepted.state, { kind: 'resume', inputId: resume.id }).state;
    const replay = acceptInput(applied, resume, { ...accepted.receipt, applied: true });
    expect(replay.state).toBe(applied);
    expect(replay.receipt.applied).toBe(true);
  });

  it('refuses reuse of a source identity for different content', () => {
    const state = parked('verdict_wait');
    const verdict = input(state, 'verdict');
    const accepted = enqueue(state, verdict);
    if (verdict.kind !== 'verdict') throw new Error('missing verdict fixture');
    expect(acceptInput(accepted, { ...verdict, outcome: 'rejected' }).receipt).toMatchObject({
      accepted: false,
      reason: 'source_conflict',
    });
  });

  it('keeps the last twenty refusals without accumulating source dispositions', () => {
    let state = parked('error');
    for (let i = 0; i < 25; i += 1) {
      const stale = input(state, 'resume', `input-${String(i)}`);
      stale.parkId = 'stale';
      state = acceptInput(state, stale).state;
    }
    expect(state.rejected).toHaveLength(20);
    expect(state.rejected[0]?.inputId).toBe('input-5');
  });

  it('does not mistake generic resume for carry-on, a stop release or a preview wakeup', () => {
    for (const kind of ['stepped_in', 'stop_point', 'preview_wait'] as const) {
      const state = parked(kind);
      expect(acceptInput(state, input(state)).receipt).toMatchObject({
        accepted: false,
        reason: 'kind_not_allowed',
      });
    }
  });
});

describe('CR gate delivery memory', () => {
  it('keeps the last delivery independent of the current cycle decisions', () => {
    const state = parked('error');
    const cursor = required(state.gates[REVIEW]);
    cursor.decisions = {};
    cursor.lastDecisions = {
      reviewer: { cycle: 1, recordId: 'reviewed-cycle-1', verdict: 'rejected', status: 'success' },
    };
    expect(crProgressStateSchema.parse(state).gates[REVIEW]?.lastDecisions).toEqual(
      cursor.lastDecisions,
    );
    const release = input(state);
    const resumed = clearFor(enqueue(state, release), {
      kind: 'resume',
      inputId: release.id,
    }).state;
    expect(resumed.gates[REVIEW]?.lastDecisions).toEqual(cursor.lastDecisions);
    expect(resumed.gates[REVIEW]?.decisions).toEqual({});
    const redone = clearFor(state, { kind: 'redo', targetStepKey: REVIEW }).state;
    expect(redone.gates[REVIEW]).toBeUndefined();
  });
  it.each([0, 3, 1.5])('refuses historical delivery cycle %s outside the gate history', (cycle) => {
    const state = fixture(2);
    required(state.gates[REVIEW]).lastDecisions = {
      reviewer: { cycle, recordId: 'last', verdict: 'rejected', status: 'success' },
    };
    expect(() => {
      assertCrState(state);
    }).toThrow('last decision has an invalid cycle');
  });
});

describe('CR clearing follows the complete pipeline suffix', () => {
  it('orders phases inside their CR child step, not by cross-scope numeric indices', () => {
    expect(pipelineOf(fixture()).steps.map((entry) => entry.key)).toEqual([
      DESIGN,
      REVIEW,
      PHASES,
      P1,
      G1,
      P2,
      G2,
      FINAL,
    ]);
  });

  it.each([
    DESIGN,
    REVIEW,
    PHASES,
  ])('redo to %s clears phase synthesis and later facts', (targetStepKey) => {
    const state = fixture();
    const order = pipelineOf(state).steps.map((entry) => entry.key);
    const target = order.indexOf(targetStepKey);
    const { state: next, effects } = clearFor(state, { kind: 'redo', targetStepKey });
    expect(effects.invalidatedStepKeys).toEqual(order.slice(target));
    expect(effects.clearAnchorsFor).toEqual(effects.invalidatedStepKeys);
    expect(effects.clearInterventionsFor).toEqual(effects.invalidatedStepKeys);
    expect(effects.supersededPhaseIds).toEqual(['p1', 'p2']);
    expect(next.phases).toEqual([]);
    expect(Object.keys(next.steps).some((key) => key.startsWith('phase:'))).toBe(false);
    for (const key of order.slice(0, target)) expect(next.steps[key]).toEqual(state.steps[key]);
    expect(next.steps[targetStepKey]).toMatchObject({
      status: 'pending',
      cycle: 0,
    });
    expect(next.steps[targetStepKey]?.assuranceLevel).toBeUndefined();
    expect(next.delivery.pr).toBeNull();
    expect(next.control.stop.passed).toBe(target >= order.indexOf(REVIEW));
  });

  it('redo inside a phase clears its suffix, later phases and later CR work', () => {
    const state = fixture();
    const { state: next, effects } = clearFor(state, { kind: 'redo', targetStepKey: G1 });
    expect(effects.invalidatedStepKeys).toEqual([G1, P2, G2, FINAL]);
    expect(next.steps[P1]).toEqual(state.steps[P1]);
    expect(next.gates[REVIEW]).toEqual(state.gates[REVIEW]);
    expect(next.gates[G1]).toBeUndefined();
    expect(next.gates[G2]).toBeUndefined();
    expect(next.counters[G1]).toBeUndefined();
    expect(next.counters[P1]).toEqual(state.counters[P1]);
    expect(next.phases.map((phase) => phase.status)).toEqual(['pending', 'pending']);
    expect(next.steps[PHASES]?.status).toBe('pending');
    expect(next.position).toMatchObject({
      crStepKey: PHASES,
      phaseId: 'p1',
      phaseStepKey: G1,
      cycle: 0,
    });
    expect(next.control.stop).toEqual(state.control.stop);
  });

  it('carry-on retires its exact step-in park and lifts a pause on that step', () => {
    const state = parked('stepped_in');
    const park = required(state.park);
    park.sourceRef = ref('step-in', 'step_in');
    park.allowedInputs = ['carry_on'];
    state.control.paused = true;
    state.control.pausedSince = AT;
    const carried: CrStateInput = {
      id: 'carry',
      kind: 'carry_on',
      source: ref('step-in', 'step_in'),
      generation: state.generation,
      parkId: park.id,
      position: { stepKey: park.stepKey, cycle: park.cycle, seq: state.seq },
      stepInId: 'step-in',
    };
    const accepted = acceptInput(state, carried);
    expect(accepted.receipt.accepted).toBe(true);
    const next = clearFor(accepted.state, { kind: 'resume', inputId: carried.id }).state;
    expect(next.park).toBeNull();
    expect(next.control.paused).toBe(false);
    expect(next.control.pausedSince).toBeNull();
  });

  it('keeps an already released stop when redoing its implementation entry, but invalidates an unreleased arrival', () => {
    const state = fixture();
    state.control.stop = {
      at: REVIEW,
      passed: true,
      epoch: 4,
      releaseRef: ref('release', 'control'),
    };
    const passed = clearFor(state, { kind: 'redo', targetStepKey: REVIEW }).state;
    expect(passed.control.stop).toEqual(state.control.stop);
    state.control.stop.passed = false;
    const waiting = clearFor(state, { kind: 'redo', targetStepKey: REVIEW }).state;
    expect(waiting.control.stop).toMatchObject({ passed: false, epoch: 5, releaseRef: null });
  });

  it('forward CR redo skips unfinished bypassed steps while retaining their evidence and counters', () => {
    const state = fixture();
    required(state.steps[REVIEW]).status = 'blocked';
    required(state.steps[PHASES]).status = 'pending';
    const prior = structuredClone(required(state.steps[REVIEW]));
    const count = structuredClone(state.counters[REVIEW]);
    const next = clearFor(state, { kind: 'redo', targetStepKey: FINAL }).state;
    expect(next.steps[DESIGN]).toEqual(state.steps[DESIGN]);
    expect(next.steps[REVIEW]).toEqual({ ...prior, status: 'skipped' });
    expect(next.counters[REVIEW]).toEqual(count);
    expect(next.gates[REVIEW]).toEqual(state.gates[REVIEW]);
    expect(next.steps[FINAL]?.status).toBe('pending');
  });
  it('forward phase redo skips only the bypassed unfinished prefix and keeps its owner', () => {
    const state = fixture();
    state.position = {
      ...state.position,
      crStepKey: PHASES,
      crStepIndex: 30,
      phaseId: 'p1',
      phaseIndex: 0,
      phaseStepKey: P1,
      phaseStepIndex: 3,
    };
    required(state.steps[P1]).status = 'running';
    required(state.steps[PHASES]).status = 'running';
    const prior = structuredClone(required(state.steps[P1]));
    const next = clearFor(state, { kind: 'redo', targetStepKey: G1 }).state;
    expect(next.steps[P1]).toEqual({ ...prior, status: 'skipped' });
    expect(next.steps[PHASES]).toEqual({ ...state.steps[PHASES], status: 'pending' });
    expect(next.counters[PHASES]).toEqual(state.counters[PHASES]);
    expect(next.counters[P1]).toEqual(state.counters[P1]);
    expect(next.steps[G1]?.status).toBe('pending');
  });
  it('backward redo leaves the complete earlier prefix unchanged', () => {
    const state = fixture();
    state.position = {
      ...state.position,
      crStepKey: PHASES,
      crStepIndex: 30,
      phaseId: 'p2',
      phaseIndex: 1,
      phaseStepKey: P2,
      phaseStepIndex: 3,
    };
    required(state.steps[REVIEW]).status = 'blocked';
    const next = clearFor(state, { kind: 'redo', targetStepKey: P1 }).state;
    expect(next.steps[REVIEW]).toEqual(state.steps[REVIEW]);
    expect(next.steps[DESIGN]).toEqual(state.steps[DESIGN]);
  });

  it('redo in the later phase reopens only its owner status and preserves the completed phase prefix', () => {
    const state = fixture();
    const next = clearFor(state, { kind: 'redo', targetStepKey: G2 }).state;
    expect(next.steps[PHASES]).toEqual({ ...state.steps[PHASES], status: 'pending' });
    expect(next.counters[PHASES]).toEqual(state.counters[PHASES]);
    expect(next.phases[0]).toEqual(state.phases[0]);
    expect(next.steps[P1]).toEqual(state.steps[P1]);
    expect(next.steps[G1]).toEqual(state.steps[G1]);
    expect(next.gates[G1]).toEqual(state.gates[G1]);
    expect(next.counters[G1]).toEqual(state.counters[G1]);
    expect(next.steps[P2]).toEqual(state.steps[P2]);
    expect(next.phases[1]?.status).toBe('pending');
  });

  it('clears only queued inputs within the invalidated suffix', () => {
    const state = fixture();
    const old = input(state, 'pause', 'earlier-input');
    old.position.stepKey = DESIGN;
    const late = input(state, 'pause', 'later-input');
    late.position.stepKey = P2;
    state.inputs = [old, late];
    const next = clearFor(state, { kind: 'redo', targetStepKey: G1 }).state;
    expect(next.inputs.map((entry) => entry.id)).toEqual(['earlier-input']);
  });

  it('recovery needs an explicitly reserved generation and clears anchors like redo', () => {
    const state = fixture();
    const restarted = clearFor(state, {
      kind: 'recover_restart',
      targetStepKey: G1,
      reservedGeneration: 1,
    });
    const redone = clearFor(state, { kind: 'redo', targetStepKey: G1 });
    expect(restarted.effects).toEqual(redone.effects);
    expect(restarted.state.generation).toBe(1);
    expect(restarted.state.seq).toBe(0);
    expect(restarted.state.steps[DESIGN]).toEqual(state.steps[DESIGN]);
    expect(restarted.state.inputs).toEqual([]);
    expect(() =>
      clearFor(state, { kind: 'recover_restart', targetStepKey: G1, reservedGeneration: 2 }),
    ).toThrow(CrStateInvariantError);
  });

  it.each([
    'completed',
    'failed',
    'cancelled',
  ] as const)('%s keeps evidence and counters while retiring actionable waits', (outcome) => {
    const state = parked('error');
    const terminal = clearFor(state, {
      kind: 'terminal',
      outcome,
      at: AT,
      evidenceRefs: [ref('end-record')],
      retiredParkRef: ref('full-park-bundle', 'record_bundle'),
    }).state;
    expect(statusOf(terminal)).toBe(outcome);
    expect(terminal.park).toBeNull();
    expect(terminal.inputs).toEqual([]);
    expect(terminal.gates).toEqual(state.gates);
    expect(terminal.panels).toEqual(state.panels);
    expect(terminal.counters).toEqual(state.counters);
    expect(clearFor(terminal, { kind: 'terminal', outcome, at: AT }).state).toBe(terminal);
    expect(acceptInput(terminal, input(terminal, 'cancel')).receipt).toMatchObject({
      accepted: false,
      reason: 'terminal',
    });
    expect(() => clearFor(terminal, { kind: 'redo', targetStepKey: DESIGN })).toThrow(
      CrStateInvariantError,
    );
  });
});

function ended(outcome: 'completed' | 'failed' | 'cancelled'): CrProgressState {
  return clearFor(parked('error'), {
    kind: 'terminal',
    outcome,
    at: AT,
    evidenceRefs: [ref('end-record')],
    retiredParkRef: ref('full-park-bundle', 'record_bundle'),
  }).state;
}

describe('restarting a failed or cancelled CR state', () => {
  it('leaves failed only into the next reserved generation, active from the target step', () => {
    const failed = ended('failed');
    const restarted = clearFor(failed, {
      kind: 'recover_restart',
      targetStepKey: DESIGN,
      reservedGeneration: failed.generation + 1,
    }).state;
    expect(restarted.lifecycle).toEqual({ kind: 'active' });
    expect(restarted).toMatchObject({ generation: failed.generation + 1, seq: 0, inputs: [] });
    expect(restarted.position.crStepKey).toBe(DESIGN);
    expect(statusOf(restarted)).not.toBe('failed');
    expect(() =>
      clearFor(failed, {
        kind: 'recover_restart',
        targetStepKey: DESIGN,
        reservedGeneration: failed.generation + 2,
      }),
    ).toThrow(CrStateInvariantError);
  });

  // A cancelled change request is redone the way a failed one is (one-redo-always-available 1.4).
  it('leaves cancelled the same way: next reserved generation, active from the target step', () => {
    const cancelled = ended('cancelled');
    const restarted = clearFor(cancelled, {
      kind: 'recover_restart',
      targetStepKey: DESIGN,
      reservedGeneration: cancelled.generation + 1,
    }).state;
    expect(restarted.lifecycle).toEqual({ kind: 'active' });
    expect(restarted).toMatchObject({ generation: cancelled.generation + 1, seq: 0, inputs: [] });
    expect(restarted.position.crStepKey).toBe(DESIGN);
    expect(statusOf(restarted)).not.toBe('cancelled');
    expect(() =>
      clearFor(cancelled, {
        kind: 'recover_restart',
        targetStepKey: DESIGN,
        reservedGeneration: cancelled.generation + 2,
      }),
    ).toThrow(CrStateInvariantError);
    expect(() => clearFor(cancelled, { kind: 'redo', targetStepKey: DESIGN })).toThrow(
      CrStateInvariantError,
    );
  });

  it('completed never restarts', () => {
    const state = ended('completed');
    expect(() =>
      clearFor(state, {
        kind: 'recover_restart',
        targetStepKey: DESIGN,
        reservedGeneration: state.generation + 1,
      }),
    ).toThrow(CrStateInvariantError);
  });

  it('a failed state still never moves within its own generation', () => {
    const failed = ended('failed');
    expect(() => clearFor(failed, { kind: 'redo', targetStepKey: DESIGN })).toThrow(
      CrStateInvariantError,
    );
  });
});

describe('CR state invariants and compatibility status', () => {
  it('starts a draft with generation zero and sequence zero', () => {
    const state = createDraftState({ crId: 'draft-1' });
    expect(state).toMatchObject({ generation: 0, seq: 0, executionEpoch: 0 });
    expect(statusOf(state)).toBe('draft');
    expect(crProgressStateSchema.safeParse(state).success).toBe(true);
    assertCrState(state);
  });

  it('retains the exact pause start through unrelated checkpoints and clears it on unpause or terminal', () => {
    const state = fixture();
    const pause = input(state, 'pause');
    const paused = clearFor(enqueue(state, pause), {
      kind: 'pause',
      inputId: pause.id,
      at: AT,
    }).state;
    const later = mutateCrState(paused, (candidate) => {
      candidate.correlationId = 'later-checkpoint';
    });
    expect(later.control.pausedSince).toBe(AT);
    const repeat = input(later, 'pause');
    const repeated = clearFor(enqueue(later, repeat), {
      kind: 'pause',
      inputId: repeat.id,
      at: '2026-10-24T00:00:00.000Z',
    }).state;
    expect(repeated.control.pausedSince).toBe(AT);
    expect(
      clearFor(repeated, { kind: 'terminal', outcome: 'cancelled', at: AT }).state.control,
    ).toMatchObject({ paused: false, pausedSince: null });
    expect(() =>
      mutateCrState(paused, (candidate) => {
        candidate.control.pausedSince = '2026-10-24T00:00:00.000Z';
      }),
    ).toThrow(/pause timestamp changed/);
    expect(() =>
      mutateCrState(paused, (candidate) => {
        candidate.control.pausedSince = null;
      }),
    ).toThrow(/pause intent and timestamp/);
    expect(() =>
      mutateCrState(state, (candidate) => {
        candidate.control.pausedSince = AT;
      }),
    ).toThrow(/pause intent and timestamp/);
  });

  it('retains existing public status precedence', () => {
    const state = fixture();
    expect(statusOf(state)).toBe('design_review');
    expect(statusOf(parked('stepped_in'))).toBe('stepped_in');
    expect(statusOf(parked('stop_point'))).toBe('paused');
    expect(statusOf(parked('preview_wait'))).toBe('design_review');
    const paused = parked('stepped_in');
    paused.control.paused = true;
    paused.control.pausedSince = AT;
    expect(statusOf(paused)).toBe('paused');
    const terminal = clearFor(paused, {
      kind: 'terminal',
      outcome: 'cancelled',
      at: AT,
      retiredParkRef: ref('park', 'record_bundle'),
    }).state;
    expect(statusOf(terminal)).toBe('cancelled');
    expect(statusOf(createCrState({ crId: 'active-1' }))).toBe('requirements');
    const phase = clearFor(fixture(), { kind: 'redo', targetStepKey: G1 }).state;
    required(phase.steps[G1]).statusOnEntry = 'design';
    expect(statusOf(phase)).toBe('implementation');
  });

  it.each([
    'cycle',
    'reviewRounds',
    'checkFailures',
    'roundAllowance',
    'checkAllowance',
  ] as const)('refuses a regressing gate %s', (count) => {
    const state = fixture();
    expect(() =>
      mutateCrState(state, (candidate) => {
        required(candidate.gates[REVIEW])[count] -= 1;
      }),
    ).toThrow(CrStateInvariantError);
  });

  it.each([
    'continuations',
    'interruptResumes',
    'retries',
  ] as const)('refuses a regressing %s counter', (count) => {
    expect(() =>
      mutateCrState(fixture(), (candidate) => {
        required(candidate.counters[DESIGN])[count] -= 1;
      }),
    ).toThrow(CrStateInvariantError);
  });

  it.each([
    'assuranceLevel',
    'assurancePinned',
    'oneWayDoor',
    'escalationPublished',
  ] as const)('retains %s across ordinary transitions', (field) => {
    expect(() =>
      mutateCrState(fixture(), (candidate) => {
        if (field === 'escalationPublished')
          required(candidate.gates[REVIEW]).escalationPublished = false;
        else if (field === 'assuranceLevel') required(candidate.steps[DESIGN]).assuranceLevel = 1;
        else required(candidate.steps[DESIGN])[field] = false;
      }),
    ).toThrow(CrStateInvariantError);
  });

  it('rejects unknown phase/step ownership, wrong cycles and missing gate records', () => {
    const mutations: ((state: CrProgressState) => void)[] = [
      (state) => {
        state.position.crStepIndex = 400;
      },
      (state) => {
        state.position.phaseId = 'missing';
      },
      (state) => {
        required(state.park).cycle += 1;
      },
      (state) => {
        Reflect.deleteProperty(state.steps, REVIEW);
      },
      (state) => {
        required(state.gates[REVIEW]).checkFailures = -1;
      },
    ];
    for (const mutation of mutations) {
      const state = parked('error');
      mutation(state);
      expect(() => {
        assertCrState(state);
      }).toThrow();
    }
  });

  it('requires explicit clearing before removing earlier progress', () => {
    const state = fixture();
    expect(() =>
      mutateCrState(state, (candidate) => {
        Reflect.deleteProperty(candidate.steps, DESIGN);
      }),
    ).toThrow(CrStateInvariantError);
    expect(() =>
      mutateCrState(state, (candidate) => {
        candidate.generation += 1;
      }),
    ).toThrow(CrStateInvariantError);
  });

  it('allows new facts to flow from revise records to later work without retaining output payloads', () => {
    const state = fixture();
    required(state.steps[DESIGN]).assuranceLevel = 1;
    required(state.steps[DESIGN]).oneWayDoor = false;
    const next = mutateCrState(state, (candidate) => {
      required(candidate.steps[DESIGN]).assuranceLevel = 3;
      required(candidate.steps[DESIGN]).oneWayDoor = true;
    });
    expect(next.steps[DESIGN]).toMatchObject({ assuranceLevel: 3, oneWayDoor: true });
    expect(crProgressStateSchema.safeParse(next).success).toBe(true);
  });

  it('rejects embedded payloads, Maps, Dates and non-JSON values', () => {
    for (const value of [
      { outputData: { full: 'payload' } },
      new Map(),
      new Date(),
      undefined,
      Number.NaN,
    ]) {
      const bad = fixture() as CrProgressState & { forbidden?: unknown };
      bad.forbidden = value;
      expect(() => {
        assertCrState(bad);
      }).toThrow();
    }
  });

  it('largest retained-reference fixture and continue-as-new JSON stay below 64 KiB', () => {
    const state = fixture();
    for (let i = 0; i < 80; i += 1) {
      state.steps[`cr/additional-${String(i)}`] = {
        ...step(100 + i),
        resultRef: ref(`historic-bundle-${String(i)}`, 'record_bundle'),
      };
    }
    assertCrState(state);
    expect(crStateBytes(state)).toBeLessThan(CR_STATE_MAX_BYTES);
    const serialized = JSON.stringify(state);
    const continued = JSON.parse(serialized) as CrProgressState;
    assertCrState(continued);
    expect(continued).toEqual(state);
  });

  it('an oversized candidate leaves the previous valid state intact', () => {
    const state = fixture();
    const serialized = JSON.stringify(state);
    expect(() =>
      mutateCrState(state, (candidate) => {
        candidate.correlationId = 'x'.repeat(CR_STATE_MAX_BYTES);
      }),
    ).toThrow(CrStateSizeError);
    expect(JSON.stringify(state)).toBe(serialized);
  });
});
