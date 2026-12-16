// The agent interface's policy (_plans/change-request-agent-interface.md, 3.1, 3.5): every branch
// of each act tool's decision — `alone` only under its condition, `approval` in every other case,
// missing facts included — and every Phase 4 tool `approval` whatever its facts; the
// classification's inputs (infrastructure, model, validation — a submit refused — delivery,
// unknown, unclassified, superseded, not failed, the cap); retry targets that rewind a gate or the
// build, and a phase's own step; and how the automatic repeats are counted from the redo rows.

import type {
  Attention,
  CrFacts,
  FailureClass,
  InFlightChangeRequest,
  InFlightState,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { factsOf } from '../../../../src/change-requests/core/agent-interface/facts.js';
import { AUTO_RETRY_CAP } from '../../../../src/change-requests/core/domain/failure-class.js';
import {
  ACT_ALONE_TOOL_NAMES,
  AUTO_RETRY_EXECUTION_PREFIX,
  automaticRepeatsOf,
  autoRetryExecutionId,
  autoRetryRecordOf,
  GATED_TOOL_NAMES,
  isActAloneTool,
  type PolicyFacts,
  policyOf,
  READ_OR_ACT_TOOL_NAMES,
  type RetryPolicyFacts,
} from '../../../../src/change-requests/features/agent-interface/policy.js';

const CR_ID = '11111111-1111-4111-8111-111111111111';
const TICKET = '22222222-2222-4222-8222-222222222222';

const STATUS_OF = new Map<InFlightState, InFlightChangeRequest['status']>([
  ['paused', 'paused'],
  ['queued', 'draft'],
]);

function item(state: InFlightState, attention: Attention | null): InFlightChangeRequest {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    id: CR_ID,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: '55555555-5555-4555-8555-555555555555',
    title: 'Add the thing',
    status: STATUS_OF.get(state) ?? 'blocked',
    station: 'design',
    step: { activityType: 'solution_architect', label: 'Design' },
    state,
    attention,
    since: '2026-10-15T10:00:00.000Z',
    enteredAt: '2026-10-15T09:00:00.000Z',
    lastProgressAt: null,
    slow: null,
    stationSteps: [],
    history: [],
    holder: null,
    costUsd: null,
    done: null,
    areas: { declared: [], changed: [], unclaimed: 0 },
    basis: { briefSha: null, baseSha: null, createdAt: 'x', startedAt: null },
  };
}

const INFRA: FailureClass = {
  kind: 'infrastructure',
  source: 'provider_error',
  detail: 'overloaded',
};

function failedFacts(recordId = 'rec-2', failureClass: FailureClass | null = INFRA): CrFacts {
  return factsOf(
    item('stuck', {
      kind: 'step_failed',
      reason: 'provider overloaded',
      failedRecord: { id: recordId, attemptNumber: 1, failureClass },
    }),
  );
}

const ticketFacts = (): CrFacts =>
  factsOf(
    item('yours', {
      kind: 'ticket_review',
      ticketId: TICKET,
      activityType: 'design_review_l3',
      href: '/x',
      editorHref: null,
    }),
  );

function retry(over: Partial<RetryPolicyFacts> = {}): RetryPolicyFacts {
  return {
    failedRecordId: 'rec-2',
    boundRecordId: null,
    candidate: { id: 'rec-2', status: 'failed', deliveryError: null, failureClass: INFRA },
    latestRecordIdOfStep: 'rec-2',
    automaticRepeats: 0,
    alreadyRetried: false,
    target: 'step',
    ...over,
  };
}

const paused = (): CrFacts => factsOf(item('paused', null));
const draft = (): CrFacts => factsOf(item('yours', { kind: 'draft_ready' }));
const at = (minute: number): Date => new Date(Date.UTC(2026, 9, 15, 10, minute));

const retryFacts = (over: Partial<RetryPolicyFacts> = {}, cr = failedFacts()): PolicyFacts => ({
  cr,
  retry: retry(over),
});

describe('the tool lists', () => {
  it('names the act-alone tools — the four, the next-actions act and skip_step — and no Phase 4 tool is one', () => {
    expect([...ACT_ALONE_TOOL_NAMES]).toEqual([
      'reconcile_cr',
      'retry_step',
      'resume_cr',
      'start_ready_draft',
      'act',
      'skip_step',
    ]);
    // agent-cr-wait-note-and-step-handoff 4.2: a skip is recorded and audited, and redoes nothing.
    expect(policyOf('skip_step', { cr: null }).decision).toBe('alone');
    for (const name of GATED_TOOL_NAMES) expect(isActAloneTool(name)).toBe(false);
    expect(new Set(GATED_TOOL_NAMES).size).toBe(GATED_TOOL_NAMES.length);
  });

  it('every Phase 4 tool needs approval, whatever its facts', () => {
    const everything: PolicyFacts = {
      cr: failedFacts(),
      reconcile: { pending: 1, deliverable: 1 },
      retry: retry(),
      resume: { owned: true, clear: true, reasons: [] },
      start: { admitted: true, actsOn: true, reasons: [] },
    };
    for (const name of GATED_TOOL_NAMES) {
      expect(policyOf(name, everything).decision, name).toBe('approval');
    }
    expect(policyOf('no_such_tool', everything).decision).toBe('approval');
  });
});

// _plans/dispatcher-keeps-work-moving.md 4.3: a read is free, an act always a person's approval.
describe('next_to_run and unblock_cr', () => {
  it.each(READ_OR_ACT_TOOL_NAMES)('%s: a read acts alone', (name) => {
    expect(policyOf(name, { cr: null, mode: 'read' })).toEqual({
      decision: 'alone',
      reason: expect.stringContaining('changes nothing'),
    });
  });

  it.each(READ_OR_ACT_TOOL_NAMES)('%s: an act, or no mode, needs approval', (name) => {
    expect(policyOf(name, { cr: failedFacts(), mode: 'act' }).decision).toBe('approval');
    expect(policyOf(name, { cr: failedFacts() }).decision).toBe('approval');
  });

  it('neither is an act-alone or a gated tool', () => {
    for (const name of READ_OR_ACT_TOOL_NAMES) {
      expect(isActAloneTool(name)).toBe(false);
      expect((GATED_TOOL_NAMES as readonly string[]).includes(name)).toBe(false);
    }
  });
});

describe('reconcile_cr', () => {
  it('alone: a pending ticket with a delivered result not yet given to its workflow', () => {
    const verdict = policyOf('reconcile_cr', {
      cr: ticketFacts(),
      reconcile: { pending: 2, deliverable: 1 },
    });
    expect(verdict).toEqual({ decision: 'alone', reason: expect.stringContaining('1 of its 2') });
  });

  it.each([
    ['not in flight', { cr: null, reconcile: { pending: 1, deliverable: 1 } }],
    ['tickets unread', { cr: ticketFacts() }],
    ['no pending ticket', { cr: ticketFacts(), reconcile: { pending: 0, deliverable: 0 } }],
    ['nothing committed', { cr: ticketFacts(), reconcile: { pending: 1, deliverable: 0 } }],
  ] as [string, PolicyFacts][])('approval: %s', (_name, facts) => {
    expect(policyOf('reconcile_cr', facts).decision).toBe('approval');
  });
});

describe('retry_step', () => {
  it('alone: infrastructure, the latest record, that step alone, under the cap', () => {
    const verdict = policyOf('retry_step', retryFacts());
    expect(verdict.decision).toBe('alone');
    expect(verdict.reason).toContain('provider_error');
    expect(policyOf('retry_step', retryFacts({ boundRecordId: 'rec-2' })).decision).toBe('alone');
    expect(
      policyOf('retry_step', retryFacts({ automaticRepeats: AUTO_RETRY_CAP - 1 })).decision,
    ).toBe('alone');
  });

  it('alone: a phase’s own step (a record of the phase, an activity of its definition)', () => {
    // The target is decided from the phase definition by the caller; an activity there is `step`.
    expect(policyOf('retry_step', retryFacts({ target: 'step' })).decision).toBe('alone');
  });

  it('approval: the change request is not in flight, or nothing failed, or another cause', () => {
    expect(policyOf('retry_step', { cr: null, retry: retry() }).decision).toBe('approval');
    const moving = factsOf(item('moving', null));
    expect(policyOf('retry_step', retryFacts({}, moving))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('Nothing failed'),
    });
    const capped = factsOf(
      item('stuck', { kind: 'session_capped', reason: 'Session capped: turns' }),
    );
    expect(policyOf('retry_step', retryFacts({}, capped))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('session_capped'),
    });
  });

  it('approval: no named record, no facts, or the record was not found', () => {
    expect(policyOf('retry_step', { cr: failedFacts() }).decision).toBe('approval');
    expect(policyOf('retry_step', retryFacts({ failedRecordId: null })).decision).toBe('approval');
    expect(policyOf('retry_step', retryFacts({ candidate: null })).decision).toBe('approval');
  });

  it('approval: the call is bound to another attempt than the failed one', () => {
    expect(policyOf('retry_step', retryFacts({ boundRecordId: 'rec-1' }))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('rec-1'),
    });
  });

  it.each([
    ['gate', 'rewinds the gate'],
    ['build', 'whole implementation'],
    ['none', 'not a step'],
  ] as const)('approval: a redo that lands on %s', (target, says) => {
    expect(policyOf('retry_step', retryFacts({ target }))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining(says),
    });
  });

  it('approval: this failed attempt was already repeated automatically', () => {
    expect(policyOf('retry_step', retryFacts({ alreadyRetried: true })).decision).toBe('approval');
  });

  it('approval: the cap is reached', () => {
    expect(policyOf('retry_step', retryFacts({ automaticRepeats: AUTO_RETRY_CAP }))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('cap'),
    });
  });

  it('approval: a later attempt superseded the failed record', () => {
    expect(policyOf('retry_step', retryFacts({ latestRecordIdOfStep: 'rec-3' }))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('superseded'),
    });
  });

  it('approval: the record did not fail', () => {
    const candidate = { id: 'rec-2', status: 'success', deliveryError: null, failureClass: INFRA };
    expect(policyOf('retry_step', retryFacts({ candidate })).reason).toContain('did not fail');
  });

  it('alone: a delivery that failed after the record closed, classified infrastructure (a push)', () => {
    const candidate = {
      id: 'rec-2',
      status: 'success',
      deliveryError: 'post-run: push dropped',
      failureClass: { kind: 'infrastructure', source: 'git_transient', detail: 'push' } as const,
    };
    expect(policyOf('retry_step', retryFacts({ candidate })).decision).toBe('alone');
  });

  const classOf = (failureClass: FailureClass | null) =>
    retryFacts({
      candidate: { id: 'rec-2', status: 'failed', deliveryError: null, failureClass },
    });

  it.each([
    [
      'validation: every submit refused',
      { kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' },
    ],
    [
      'validation: a result of the wrong shape',
      { kind: 'validation', source: 'result_shape', detail: 'shape' },
    ],
    ['model: a turn ceiling', { kind: 'model', source: 'ceiling', detail: 'max_turns' }],
    ['model: no submit', { kind: 'model', source: 'no_submit', detail: 'no_submit' }],
    [
      'delivery: the step commit',
      { kind: 'delivery', source: 'post_run_delivery', detail: 'delivery' },
    ],
    ['unknown: anything thrown', { kind: 'unknown', source: 'thrown', detail: 'TypeError' }],
  ] as [string, FailureClass][])('approval: %s', (_name, failureClass) => {
    expect(policyOf('retry_step', classOf(failureClass))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('not classified as infrastructure'),
    });
  });

  it('approval: an unclassified failure', () => {
    expect(policyOf('retry_step', classOf(null))).toMatchObject({
      decision: 'approval',
      reason: expect.stringContaining('not classified'),
    });
  });

  it.each([
    [
      'provider_unavailable',
      { kind: 'infrastructure', source: 'provider_unavailable', detail: 'unreachable' },
    ],
    ['git_transient', { kind: 'infrastructure', source: 'git_transient', detail: 'push' }],
  ] as [string, FailureClass][])('alone: infrastructure from %s', (_name, failureClass) => {
    expect(policyOf('retry_step', classOf(failureClass)).decision).toBe('alone');
  });
});

describe('resume_cr', () => {
  it('alone: the Dispatcher owns the pause and every condition is clear', () => {
    expect(
      policyOf('resume_cr', { cr: paused(), resume: { owned: true, clear: true, reasons: [] } })
        .decision,
    ).toBe('alone');
  });

  it("approval: a person's pause, whatever else is clear", () => {
    expect(
      policyOf('resume_cr', { cr: paused(), resume: { owned: false, clear: true, reasons: [] } }),
    ).toMatchObject({ decision: 'approval', reason: expect.stringContaining("person's pause") });
  });

  it('approval: owned, but something keeps it paused (the switch off included)', () => {
    const verdict = policyOf('resume_cr', {
      cr: paused(),
      resume: {
        owned: true,
        clear: false,
        reasons: ['the Dispatcher is switched off for the customer', 'it still waits for CR-3'],
      },
    });
    expect(verdict.decision).toBe('approval');
    expect(verdict.reason).toContain('switched off');
    expect(verdict.reason).toContain('CR-3');
  });

  it('approval: the Dispatcher could not be asked', () => {
    expect(policyOf('resume_cr', { cr: paused() }).decision).toBe('approval');
  });
});

describe('start_ready_draft', () => {
  it('alone: admitted, the Dispatcher on', () => {
    expect(
      policyOf('start_ready_draft', {
        cr: draft(),
        start: { admitted: true, actsOn: true, reasons: [] },
      }).decision,
    ).toBe('alone');
  });

  it('approval: admitted, but the Dispatcher is switched off for the customer', () => {
    expect(
      policyOf('start_ready_draft', {
        cr: draft(),
        start: { admitted: true, actsOn: false, reasons: ['switched off'] },
      }),
    ).toMatchObject({ decision: 'approval', reason: expect.stringContaining('switched off') });
  });

  it('approval: not admitted', () => {
    expect(
      policyOf('start_ready_draft', {
        cr: draft(),
        start: { admitted: false, actsOn: true, reasons: ['3 starts were made in the last hour'] },
      }),
    ).toMatchObject({ decision: 'approval', reason: expect.stringContaining('3 starts') });
  });

  it('approval: the Dispatcher could not be asked', () => {
    expect(policyOf('start_ready_draft', { cr: draft() }).decision).toBe('approval');
  });
});

const rec = (id: string, minute: number) => ({ id, createdAt: at(minute) });
const auto = (recordId: string, minute: number) => ({
  executionId: autoRetryExecutionId(recordId),
  requestedAt: at(minute),
});
const personRedo = (minute: number) => ({ executionId: null, requestedAt: at(minute) });
const approvedRedo = (minute: number) => ({
  executionId: '0b8f1f5e-7a52-4b55-9d0e-9e0e1d1d1d1d',
  requestedAt: at(minute),
});

describe('automatic repeats, from the redo rows', () => {
  it('marks an act alone by the failed record it repeats, and nothing else', () => {
    expect(autoRetryExecutionId('rec-1')).toBe(`${AUTO_RETRY_EXECUTION_PREFIX}rec-1`);
    expect(autoRetryRecordOf(autoRetryExecutionId('rec-1'))).toBe('rec-1');
    expect(autoRetryRecordOf(null)).toBeNull();
    expect(autoRetryRecordOf('0b8f1f5e-7a52-4b55-9d0e-9e0e1d1d1d1d')).toBeNull();
    expect(autoRetryRecordOf(AUTO_RETRY_EXECUTION_PREFIX)).toBeNull();
  });

  it('none yet: the first failure', () => {
    expect(
      automaticRepeatsOf({ stepRecords: [rec('r1', 0)], currentRecordId: 'r1', redos: [] }),
    ).toEqual({ automaticRepeats: 0, alreadyRetried: false });
  });

  it('counts each automatic repeat since the step’s last attempt that was not one', () => {
    const stepRecords = [rec('r1', 0), rec('r2', 2), rec('r3', 4)];
    expect(
      automaticRepeatsOf({ stepRecords, currentRecordId: 'r2', redos: [auto('r1', 1)] }),
    ).toEqual({ automaticRepeats: 1, alreadyRetried: false });
    expect(
      automaticRepeatsOf({
        stepRecords,
        currentRecordId: 'r3',
        redos: [auto('r1', 1), auto('r2', 3)],
      }),
    ).toEqual({ automaticRepeats: 2, alreadyRetried: false });
  });

  it("a person's or an approved redo starts the count again", () => {
    const stepRecords = [rec('r1', 0), rec('r2', 2), rec('r3', 6)];
    for (const reset of [personRedo(5), approvedRedo(5)]) {
      expect(
        automaticRepeatsOf({
          stepRecords,
          currentRecordId: 'r3',
          redos: [auto('r1', 1), auto('r2', 3), reset],
        }),
      ).toEqual({ automaticRepeats: 0, alreadyRetried: false });
    }
  });

  it('a Temporal retry inside an automatic repeat stays in its chain', () => {
    // r2 (the repeat) and r2b (Temporal's own retry of it) both come after the automatic redo.
    const stepRecords = [rec('r1', 0), rec('r2', 2), rec('r2b', 3)];
    expect(
      automaticRepeatsOf({ stepRecords, currentRecordId: 'r2b', redos: [auto('r1', 1)] }),
    ).toEqual({ automaticRepeats: 1, alreadyRetried: false });
  });

  it('another step’s automatic repeats are not this step’s', () => {
    expect(
      automaticRepeatsOf({
        stepRecords: [rec('r1', 0)],
        currentRecordId: 'r1',
        redos: [auto('other', 0)],
      }),
    ).toEqual({ automaticRepeats: 0, alreadyRetried: false });
  });

  it('says when this very record was already repeated', () => {
    expect(
      automaticRepeatsOf({
        stepRecords: [rec('r1', 0)],
        currentRecordId: 'r1',
        redos: [auto('r1', 1)],
      }),
    ).toEqual({ automaticRepeats: 1, alreadyRetried: true });
  });
});
