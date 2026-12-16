// PipelineView's attention rules (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a "The states, and the rules that decide them"): each rule on its own, the
// order they are asked in, the park rules on a gate step, and quiet.

import { describe, expect, it } from 'vitest';
import {
  at,
  crFacts,
  eventRow,
  recordFacts,
  ticketFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { currentStep } from '../../../src/change-requests/core/pipeline/in-flight/current-step.js';
import type { ChangeRequestFacts } from '../../../src/change-requests/core/pipeline/in-flight/facts.js';
import { decide, RULES } from '../../../src/change-requests/core/pipeline/in-flight/rules/index.js';
import type {
  RuleFacts,
  RuleOutcome,
} from '../../../src/change-requests/core/pipeline/in-flight/rules/rule.js';
import { ticketKindOf } from '../../../src/change-requests/infrastructure/data/prisma/PrismaPipelineFacts.js';
import type { WorkflowHealth } from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { projectRuleFacts } from '../../_helpers/projected-rule-facts.js';

const MIN = 60_000;
const NAMES = new Map([
  ['solution_architect', 'Solution architect'],
  ['design_review_l2', 'Design Review L2'],
]);
const ARCHITECT_KEY = 'default-cr-2--solution_architect/cycle-1';
const HEALTHY: WorkflowHealth = {
  stuck: false,
  attempt: 1,
  reason: null,
  pending: null,
  runId: null,
};

function facts(
  cr: ChangeRequestFacts,
  extra: Partial<Omit<RuleFacts, 'cr' | 'step' | 'park'>> = {},
  currentRecordIds?: readonly string[],
): RuleFacts {
  const projected = projectRuleFacts(cr, currentRecordIds);
  return {
    cr: projected.cr,
    now: at(30),
    step: currentStep(projected.cr, NAMES, undefined, projected.view),
    park: projected.view.park,
    health: HEALTHY,
    holdingCheck: null,
    names: NAMES,
    thresholds: {
      quietAfterMs: 10 * MIN,
      notPickedUpAfterMs: 2 * MIN,
      waitOverdueMs: 72 * 60 * MIN,
    },
    ...extra,
  };
}

function running(overrides: Partial<ChangeRequestFacts> = {}): ChangeRequestFacts {
  return crFacts({
    records: [
      recordFacts('solution_architect', ARCHITECT_KEY, {
        status: 'in_progress',
        startedAt: at(20),
        completedAt: null,
        lastProgressAt: at(29),
      }),
    ],
    ...overrides,
  });
}

// A park, as the workflow publishes it.
function park(
  cr: ChangeRequestFacts,
  minute: number,
  data: Record<string, unknown>,
): ChangeRequestFacts['parks'][number] {
  return eventRow(cr.id, 'cr.blocked', at(minute), {
    stepIndex: 2,
    activityType: null,
    blockKind: 'error',
    ...data,
  });
}

function outcome(f: RuleFacts): RuleOutcome {
  return decide(f);
}

describe('the rules, each on its own', () => {
  it('holds running work in an outage, since the step started', () => {
    const cr = running();
    const out = outcome(facts(cr, { holdingCheck: 'temporal.worker_queue', health: null }));
    expect(out).toEqual({ state: 'held', attention: null, since: at(20) });
  });

  it('holds nothing that is not running: a blocked CR is decided as ever', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [park(cr, 25, { reason: 'boom' })];
    expect(outcome(facts(cr, { holdingCheck: 'probe.temporal', health: null })).state).toBe(
      'stuck',
    );
  });

  // Plan developer-loop-speed-and-judge-convergence 7.4: the redo from the step it is at is
  // offered first (the one redo is legal on a stranded run), then the step itself.
  it('calls a workflow that cannot replay stuck, with the failure', () => {
    const cr = running();
    const out = outcome(
      facts(cr, {
        health: { stuck: true, attempt: 4, reason: 'nondeterminism', pending: null, runId: null },
      }),
    );
    expect(out.state).toBe('stuck');
    expect(out.attention).toEqual({
      kind: 'cannot_replay',
      reason: 'nondeterminism',
    });
  });

  it('does not call a first failed attempt stuck', () => {
    const out = outcome(
      facts(running(), {
        health: { stuck: true, attempt: 1, reason: null, pending: null, runId: null },
      }),
    );
    expect(out.state).toBe('moving');
  });

  it('is paused since the pause, and stuck once the pause is overdue', () => {
    const cr = running({ status: 'paused', pausedAt: at(10) });
    expect(outcome(facts(cr))).toEqual({ state: 'paused', attention: null, since: at(10) });

    const late = outcome(facts(cr, { now: new Date(at(10).getTime() + 73 * 60 * MIN) }));
    expect(late.state).toBe('stuck');
    expect(late.since).toEqual(at(10));
    expect(late.attention).toEqual({
      kind: 'paused_long',
      pausedForMs: 73 * 60 * MIN,
    });
  });

  // _plans/mvp-rework/10-cr-orchestration.md: waiting at its stop point reads `paused`, but no person
  // paused it — paused since it arrived, never overdue, never Stuck with Resume.
  it('waiting at its stop point is paused since it arrived, never stuck', () => {
    const cr = running({
      status: 'paused',
      pausedAt: null,
      stop: { stopAfter: 'detailed_design', stoppedAt: at(10), releasedBy: null, releasedAt: null },
    });
    expect(outcome(facts(cr))).toEqual({ state: 'paused', attention: null, since: at(10) });
    const late = outcome(facts(cr, { now: new Date(at(10).getTime() + 30 * 24 * 60 * MIN) }));
    expect(late).toEqual({ state: 'paused', attention: null, since: at(10) });
  });

  // 04-join-any-session: a person's step-in is theirs, with who and since, until it is overdue.
  it('is yours while a person is stepped in, and stuck once the step-in is overdue', () => {
    const cr = running({ status: 'stepped_in' });
    cr.stepIn = { id: 'si-1', by: 'ann', since: at(10), conversationId: 'conv-1' };
    const now = outcome(facts(cr, { now: new Date(at(10).getTime() + 5 * MIN) }));
    expect(now.state).toBe('yours');
    expect(now.since).toEqual(at(10));
    expect(now.attention).toMatchObject({
      kind: 'stepped_in',
      stepInId: 'si-1',
      by: 'ann',
      since: at(10).toISOString(),
      conversationId: 'conv-1',
    });

    const late = outcome(facts(cr, { now: new Date(at(10).getTime() + 73 * 60 * MIN) }));
    expect(late.state).toBe('stuck');
    expect(late.attention).toMatchObject({
      kind: 'stepped_in_long',
      by: 'ann',
      steppedInForMs: 73 * 60 * MIN,
    });
  });

  it.each([
    ['human', 'cr_reviewer', 'ticket_review'],
    ['human', 'developer', 'ticket_task'],
    ['auto_session', 'solution_architect', 'ticket_session'],
    ['user_session', 'design_review_l3', 'ticket_editor'],
    // 05-asking-the-person: a run's ask, never `ticket_task` with Mark done.
    ['ask', 'solution_architect', 'ticket_ask'],
  ] as const)('a %s ticket on %s is yours: %s', (kind, activityType, attention) => {
    const cr = running({ status: 'blocked' });
    cr.tickets = [ticketFacts(kind, activityType, { createdAt: at(22) })];
    const out = outcome(facts(cr));
    const href = `/change-requests/${cr.id}?step=${activityType}`;
    expect(out).toEqual({
      state: 'yours',
      since: at(22),
      attention: {
        kind: attention,
        ticketId: cr.tickets[0]?.id,
        activityType,
        href,
        editorHref: null,
      },
    });
  });

  it('is stuck on a spent session, since the park, and Resume clears it', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [park(cr, 25, { reason: 'session capped (budget)' })];
    const out = outcome(facts(cr));
    expect(out.state).toBe('stuck');
    expect(out.since).toEqual(at(25));
    expect(out.attention).toMatchObject({
      kind: 'session_capped',
      reason: 'session capped (budget)',
    });
  });

  it('is stuck on a failed step with the park reason, else the record’s error', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [park(cr, 25, { reason: 'the model gave up' })];
    expect(outcome(facts(cr)).attention).toMatchObject({
      kind: 'step_failed',
      reason: 'the model gave up',
    });

    const unparked = running({ status: 'blocked' });
    unparked.records = [
      recordFacts('solution_architect', ARCHITECT_KEY, {
        status: 'failed',
        errorMessage: 'crash',
        completedAt: at(24),
      }),
    ];
    const out = outcome(facts(unparked));
    expect(out.attention).toMatchObject({ kind: 'step_failed', reason: 'crash' });
    expect(out.since).toEqual(at(24));
  });

  // _plans/change-request-agent-interface.md 3.2: the failed attempt, with its typed class.
  it('a failed step names the failed attempt and its failure class', () => {
    const cr = running({ status: 'blocked' });
    const failed = recordFacts('solution_architect', ARCHITECT_KEY, {
      status: 'failed',
      errorMessage: 'rate limited',
      attemptNumber: 2,
      failureClass: { kind: 'infrastructure', source: 'provider_error', detail: 'rate_limited' },
      completedAt: at(24),
    });
    cr.records = [failed];
    expect(outcome(facts(cr)).attention).toMatchObject({
      kind: 'step_failed',
      failedRecord: {
        id: failed.id,
        attemptNumber: 2,
        failureClass: { kind: 'infrastructure', source: 'provider_error', detail: 'rate_limited' },
      },
    });

    // A delivery that failed after the record closed keeps the agent's status and no error
    // message: the class alone says it failed.
    const parkedOnPush = running({ status: 'blocked' });
    const delivered = recordFacts('solution_architect', ARCHITECT_KEY, {
      status: 'success',
      failureClass: { kind: 'infrastructure', source: 'git_transient', detail: 'push' },
    });
    parkedOnPush.records = [delivered];
    expect(outcome(facts(parkedOnPush)).attention).toMatchObject({
      kind: 'step_failed',
      failedRecord: { id: delivered.id, failureClass: { source: 'git_transient' } },
    });

    // Without a record carrying a failure, the park names its own (_plans/next-actions.md 4.3):
    // the last of the canonical park's records; the park says why.
    const onlyParked = running({ status: 'blocked' });
    onlyParked.parks = [park(onlyParked, 25, { reason: 'the model gave up' })];
    expect(outcome(facts(onlyParked)).attention).toMatchObject({
      kind: 'step_failed',
      reason: 'the model gave up',
      failedRecord: { id: onlyParked.records[0]?.id, failureClass: null },
    });

    // With no park record the step holds, the step's last failed record.
    const noParkRecord = running({ status: 'blocked' });
    noParkRecord.parks = [park(noParkRecord, 25, { reason: 'the model gave up' })];
    expect(outcome(facts(noParkRecord, {}, [])).attention).toMatchObject({
      kind: 'step_failed',
      failedRecord: null,
    });
  });

  it('shows a draft as queued since it was made', () => {
    const cr = crFacts({ status: 'draft', startedAt: null, definition: null });
    expect(outcome(facts(cr, { health: null }))).toEqual({
      state: 'queued',
      attention: null,
      since: at(0),
    });
  });

  it('is stuck when a scheduled step is not picked up, from its current attempt', () => {
    const cr = crFacts({ status: 'design' });
    const pending = {
      state: 'scheduled' as const,
      scheduledAt: at(27).toISOString(),
      attempt: 2,
      lastHeartbeatAt: null,
    };
    const out = outcome(facts(cr, { health: { ...HEALTHY, pending } }));
    expect(out.state).toBe('stuck');
    expect(out.since).toEqual(at(27));
    expect(out.attention).toMatchObject({ kind: 'not_picked_up', waitingForMs: 3 * MIN });

    const recent = { ...pending, scheduledAt: at(29).toISOString() };
    expect(outcome(facts(cr, { health: { ...HEALTHY, pending: recent } })).state).toBe('moving');
    const started = { ...pending, state: 'started' as const };
    expect(outcome(facts(cr, { health: { ...HEALTHY, pending: started } })).state).toBe('moving');
  });

  it('is stuck when a running agent step makes no progress, since its last', () => {
    const cr = running();
    const [record] = cr.records;
    if (record === undefined) throw new Error('a record');
    record.startedAt = at(5);
    record.lastProgressAt = at(15);
    const out = outcome(facts(cr));
    expect(out.state).toBe('stuck');
    expect(out.since).toEqual(at(15));
    expect(out.attention).toEqual({
      kind: 'quiet',
      quietForMs: 15 * MIN,
      correlationId: 'corr-1',
    });
  });

  it('counts a record with no progress mark from its start', () => {
    const cr = running();
    const [record] = cr.records;
    if (record === undefined) throw new Error('a record');
    record.lastProgressAt = null;
    record.startedAt = at(12);
    expect(outcome(facts(cr))).toMatchObject({ state: 'stuck', since: at(12) });
  });

  it('is done since it completed', () => {
    const cr = crFacts({ status: 'completed', completedAt: at(28) });
    expect(outcome(facts(cr, { health: null }))).toEqual({
      state: 'done',
      attention: null,
      since: at(28),
    });
  });

  it('is moving otherwise, since the step started', () => {
    expect(outcome(facts(running()))).toEqual({ state: 'moving', attention: null, since: at(20) });
  });

  it('is moving since the resume when the step ran again after a park', () => {
    const cr = running();
    cr.records = [
      recordFacts('solution_architect', ARCHITECT_KEY, { status: 'failed', startedAt: at(5) }),
      recordFacts('solution_architect', ARCHITECT_KEY, {
        status: 'in_progress',
        startedAt: at(21),
        completedAt: null,
        lastProgressAt: at(29),
      }),
    ];
    cr.parks = [park(cr, 10, { reason: 'boom' })];
    expect(
      outcome(
        facts(
          cr,
          {},
          cr.records.slice(1).map((record) => record.id),
        ),
      ).since,
    ).toEqual(at(21));
  });

  // Fourteen since 04-join-any-session added the step-in rule (intended change).
  it('asks fourteen rules, moving last', () => {
    expect(RULES).toHaveLength(14);
    expect(RULES.at(-1)?.name).toBe('moving');
  });
});

describe('the order', () => {
  it('a paused CR with a ticket is paused', () => {
    const cr = running({ status: 'paused', pausedAt: at(10) });
    cr.tickets = [ticketFacts('human', 'cr_reviewer')];
    expect(outcome(facts(cr)).state).toBe('paused');
  });

  it('a blocked CR with a ticket is yours', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [park(cr, 25, { reason: 'waiting on a person', blockKind: 'human' })];
    cr.tickets = [ticketFacts('human', 'cr_reviewer')];
    expect(outcome(facts(cr)).state).toBe('yours');
  });

  it('held comes before stuck', () => {
    const quiet = running();
    const [record] = quiet.records;
    if (record === undefined) throw new Error('a record');
    record.startedAt = at(0);
    record.lastProgressAt = at(1);
    expect(outcome(facts(quiet)).state).toBe('stuck');
    expect(outcome(facts(quiet, { holdingCheck: 'temporal.worker_queue' })).state).toBe('held');
    const cannotReplay = { stuck: true, attempt: 3, reason: null, pending: null, runId: null };
    expect(
      outcome(facts(running(), { holdingCheck: 'temporal.worker_queue', health: cannotReplay }))
        .state,
    ).toBe('held');
  });

  it('quiet clears on the next progress', () => {
    const cr = running();
    const [record] = cr.records;
    if (record === undefined) throw new Error('a record');
    record.startedAt = at(0);
    record.lastProgressAt = at(5);
    expect(outcome(facts(cr)).state).toBe('stuck');
    record.lastProgressAt = at(29);
    expect(outcome(facts(cr)).state).toBe('moving');
  });

  it('a draft is queued whatever it carries: its turn is not PipelineView’s', () => {
    const cr = crFacts({ status: 'draft', startedAt: null, declaredAreas: ['payments'] });
    expect(outcome(facts(cr, { health: null }))).toMatchObject({
      state: 'queued',
      attention: null,
    });
  });

  it('a closed CR with a leftover ticket is not yours', () => {
    const cr = crFacts({ status: 'completed', completedAt: at(28) });
    cr.tickets = [ticketFacts('human', 'cr_reviewer')];
    expect(outcome(facts(cr, { health: null })).state).toBe('done');
  });
});

// Parked at the design review, its third round run.
function atGate(): ChangeRequestFacts {
  return running({
    status: 'blocked',
    records: [
      recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-3', {
        cycle: 3,
        startedAt: at(20),
      }),
    ],
  });
}

describe('the park rules on a gate step', () => {
  const GATE = { phaseId: null, producer: 'solution_architect' };

  it('a gate that ran out of cycles is gate_parked, with its label', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: 'gate cycle: 3 cycles exhausted',
        gate: GATE,
      }),
      eventRow(cr.id, 'cr.gate.max_cycles', at(25), {
        producer: 'solution_architect',
        passed: false,
      }),
    ];
    const out = outcome(facts(cr));
    expect(out).toEqual({
      state: 'stuck',
      since: at(26),
      attention: {
        kind: 'gate_parked',
        reason: 'gate cycle: 3 cycles exhausted',
        gateLabel: 'Design review',
        parkedBecause: 'exhausted',
        producer: 'solution_architect',
      },
    });
  });

  it('a session cap on a gate step is session_capped, not gate_parked', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: 'session capped (max_turns)',
        gate: GATE,
      }),
    ];
    expect(outcome(facts(cr)).attention?.kind).toBe('session_capped');
  });

  it('a validator with no verdict on a gate step is step_failed', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: 'design_review_security produced no verdict: timeout',
        gate: GATE,
      }),
    ];
    expect(outcome(facts(cr)).attention).toMatchObject({
      kind: 'step_failed',
      reason: 'design_review_security produced no verdict: timeout',
    });
  });

  it('a pass-through exhaustion before a crash on the same gate is step_failed', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: 'crash',
        gate: GATE,
      }),
      eventRow(cr.id, 'cr.gate.max_cycles', at(25), {
        producer: 'solution_architect',
        passed: true,
      }),
    ];
    expect(outcome(facts(cr)).attention?.kind).toBe('step_failed');
  });

  it('a phase gate that ran out is gate_parked only for its own phase', () => {
    const phase = { phaseId: 'phase-2-id', producer: 'developer' };
    const cr = running({ status: 'blocked' });
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 2,
        blockKind: 'error',
        reason: 'spent',
        gate: phase,
      }),
      eventRow(
        cr.id,
        'cr.gate.max_cycles',
        at(25),
        { producer: 'developer', passed: false },
        'phase-2-id',
      ),
    ];
    expect(outcome(facts(cr)).attention).toMatchObject({
      kind: 'gate_parked',
      gateLabel: 'Code review',
    });

    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 2,
        blockKind: 'error',
        reason: 'spent',
        gate: phase,
      }),
      eventRow(
        cr.id,
        'cr.gate.max_cycles',
        at(25),
        { producer: 'developer', passed: false },
        'phase-1-id',
      ),
    ];
    expect(outcome(facts(cr)).attention?.kind).toBe('step_failed');
  });
});

// A merge conflict with the target branch (_plans/merge-conflict-with-main.md 3.4, Decision 4):
// read from the last park's reason, wherever the check's words sit in it.
describe('a merge conflict with the target branch', () => {
  const GATE = { phaseId: null, producer: 'solution_architect' };
  const REFUSED = 'Merge conflict with develop in src/picker.ts, logo.png';

  it('the final review’s refusal is base_conflict, its reason without the gate’s prefix', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: `cr_reviewer produced no verdict: ${REFUSED}`,
        gate: GATE,
      }),
    ];
    expect(outcome(facts(cr))).toEqual({
      state: 'stuck',
      since: at(26),
      attention: {
        kind: 'base_conflict',
        reason: REFUSED,
      },
    });
  });

  it('the close’s refusal, which names no gate, is base_conflict too', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [park(cr, 25, { activityType: 'cr_closer', reason: REFUSED })];
    expect(outcome(facts(cr)).attention).toMatchObject({ kind: 'base_conflict', reason: REFUSED });
  });

  it('comes before gate_parked: an exhaustion right before the park does not make it overridable', () => {
    const cr = atGate();
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 3,
        blockKind: 'error',
        reason: `cr_reviewer produced no verdict: ${REFUSED}`,
        gate: GATE,
      }),
      eventRow(cr.id, 'cr.gate.max_cycles', at(25), {
        producer: 'solution_architect',
        passed: false,
      }),
    ];
    expect(outcome(facts(cr)).attention?.kind).toBe('base_conflict');
  });

  it('an ordinary park after a merge conflict is that park’s: step_failed', () => {
    const cr = running({ status: 'blocked' });
    cr.parks = [
      park(cr, 20, { reason: REFUSED }),
      park(cr, 25, {
        reason: 'Could not check whether develop merges into this change request: timed out',
      }),
    ];
    expect(outcome(facts(cr)).attention).toMatchObject({ kind: 'step_failed' });
  });

  it('a person’s ticket and a session cap come first', () => {
    const waiting = running({ status: 'blocked' });
    waiting.parks = [park(waiting, 25, { reason: REFUSED })];
    waiting.tickets = [ticketFacts('human', 'cr_reviewer')];
    expect(outcome(facts(waiting)).state).toBe('yours');

    const capped = running({ status: 'blocked' });
    capped.parks = [park(capped, 25, { reason: 'session capped (budget)' })];
    expect(outcome(facts(capped)).attention?.kind).toBe('session_capped');
  });
});

describe('quiet', () => {
  it('a retried step counts from its new start, not the mark of the attempt before', () => {
    const cr = running();
    const [record] = cr.records;
    if (record === undefined) throw new Error('a record');
    record.lastProgressAt = at(2);
    record.startedAt = at(25);
    expect(outcome(facts(cr))).toMatchObject({ state: 'moving' });
  });

  it('a system step in progress for an hour (a CI run) is moving, never quiet', () => {
    const cr = crFacts({
      status: 'implementation',
      phases: [{ id: 'p1', number: 1, status: 'in_progress' }],
      records: [
        recordFacts('remote_ci', 'phase-1--default-phase-3--remote_ci/cycle-1', {
          mode: 'system',
          phaseId: 'p1',
          status: 'in_progress',
          startedAt: at(-30),
          completedAt: null,
          lastProgressAt: null,
        }),
      ],
    });
    expect(outcome(facts(cr))).toEqual({ state: 'moving', attention: null, since: at(-30) });
  });
});

// 05-asking-the-person: the Prisma facts reader's row kind, before the rule sees it — an `ask` row
// stays `ask` (else the rule would make it `ticket_task` with Mark done).
describe('ticketKindOf (the Prisma facts reader)', () => {
  it('keeps the four kinds the rule knows; anything else is a person’s step', () => {
    expect(ticketKindOf('ask')).toBe('ask');
    expect(ticketKindOf('auto_session')).toBe('auto_session');
    expect(ticketKindOf('user_session')).toBe('user_session');
    expect(ticketKindOf('human')).toBe('human');
    expect(ticketKindOf('interactive')).toBe('human');
  });
});
