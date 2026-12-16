// The audit's gate, submit, step, ticket, cost, failover and gap checks
// (_plans/cr-retro/run-audit-service.md, 2.2 and 2.3) over fixture views: each passes, fails with
// the finding it should (its step and key), and is not applicable where the record holds nothing
// it is about.
// `steps.overran@2` (_plans/settings-registry/step-execution-limits.md, 4.1) judges by 75 % of the
// CR's frozen step timeout: at the default, under an override, with no key or no snapshot, and on
// each side of the boundary.
// `steps.stepped_in@1` (04-join-any-session, `audit@8`): information only — a row per step-in from
// the record's `step_ins` part, never a finding.

import { describe, expect, it } from 'vitest';

import { costUnpriced } from '../../../src/run-insights/core/run-audit/checks/cost-unpriced.js';
import { gatesBypassed } from '../../../src/run-insights/core/run-audit/checks/gates-bypassed.js';
import { gatesFailed } from '../../../src/run-insights/core/run-audit/checks/gates-failed.js';
import { recordGaps } from '../../../src/run-insights/core/run-audit/checks/record-gaps.js';
import { stepsFailed } from '../../../src/run-insights/core/run-audit/checks/steps-failed.js';
import {
  stepsOverran,
  stepsOverranFrozenWindow,
} from '../../../src/run-insights/core/run-audit/checks/steps-overran.js';
import { stepsSteppedIn } from '../../../src/run-insights/core/run-audit/checks/steps-stepped-in.js';
import { submitsRejected } from '../../../src/run-insights/core/run-audit/checks/submits-rejected.js';
import { subscriptionsFailovers } from '../../../src/run-insights/core/run-audit/checks/subscriptions-failovers.js';
import { ticketsWaited } from '../../../src/run-insights/core/run-audit/checks/tickets-waited.js';
import {
  at,
  attemptOf,
  eventOf,
  sessionOf,
  ticketOf,
  viewOf,
} from '../../fixtures/run-records/views.js';

const ITERATED = eventOf('cr.gate.cycle.iterated', { producer: 'solution_architect', cycle: 1 });

describe('gates.failed@1', () => {
  it('is not applicable with no event log', () => {
    expect(gatesFailed.run(viewOf()).status).toBe('not_applicable');
  });

  it('passes when every gate closed within its rounds', () => {
    expect(gatesFailed.run(viewOf({ events: [ITERATED] }))).toEqual({
      status: 'pass',
      findings: [],
    });
  });

  it('fails, blocking, on a loop out of rounds and on a suspected false pass', () => {
    const view = viewOf({
      events: [
        ITERATED,
        eventOf('cr.gate.max_cycles', {
          producer: 'release_planner',
          validators: ['plan_review'],
          accumulated: [],
          passed: true,
          mustFixOutstanding: false,
        }),
        eventOf('cr.review.suspected_false_success', { producer: 'developer', cycle: 2 }),
      ],
    });
    const result = gatesFailed.run(view);
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'gate_max_cycles',
        severity: 'major',
        step: 'release_planner',
        key: 'max_cycles',
      }),
      expect.objectContaining({
        category: 'review_false_success',
        step: 'developer',
        key: 'suspected_false_success',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('let the work through');
  });
});

describe('gates.bypassed@1', () => {
  it('is not applicable with no event log', () => {
    expect(gatesBypassed.run(viewOf()).status).toBe('not_applicable');
  });

  it('passes when no gate was overridden and no lens left out', () => {
    expect(gatesBypassed.run(viewOf({ events: [ITERATED] })).status).toBe('pass');
  });

  it('records an override with who and why, and each skipped lens with its reason', () => {
    const view = viewOf({
      events: [
        eventOf('cr.gate.overridden', {
          stepIndex: 4,
          producer: 'developer',
          by: 'auth0|ada',
          reason: 'the reviewer is looping on a style nit',
        }),
        eventOf('cr.gate.lens_skipped', {
          cycle: 1,
          producer: 'solution_architect',
          skipped: [
            { activityType: 'design_review_cost', reason: 'no new paid service' },
            { activityType: 'design_review_ops', reason: 'no deploy change' },
          ],
        }),
      ],
    });
    const result = gatesBypassed.run(view);
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'gate_overridden',
        severity: 'minor',
        step: 'developer',
        key: 'overridden',
      }),
      expect.objectContaining({
        category: 'gate_lens_skipped',
        step: 'solution_architect',
        key: 'design_review_cost',
      }),
      expect.objectContaining({
        category: 'gate_lens_skipped',
        step: 'solution_architect',
        key: 'design_review_ops',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('auth0|ada');
    expect(result.findings[0]?.title).toContain('style nit');
  });
});

describe('submits.rejected@1', () => {
  it('is not applicable when no attempt had a submit tool', () => {
    expect(
      submitsRejected.run(viewOf({ attempts: [attemptOf({ activityType: 'close_cr' })] })).status,
    ).toBe('not_applicable');
  });

  it('passes below the threshold', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          submitAttempts: 3,
          submitRejections: [
            { kind: 'schema', issues: [] },
            { kind: 'gate', issues: [] },
          ],
        }),
      ],
    });
    expect(submitsRejected.run(view).status).toBe('pass');
  });

  it('fails at the threshold, keyed by the kinds refused', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'release_planner',
          submitAttempts: 4,
          submitRejections: [
            { kind: 'schema', issues: [] },
            { kind: 'gate', issues: [] },
            { kind: 'schema', issues: [] },
          ],
        }),
      ],
    });
    const result = submitsRejected.run(view);
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'submits_rejected',
        step: 'release_planner',
        key: 'gate+schema',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('3 of 4');
    expect(result.metrics).toEqual({ refused: 3, threshold: 3 });
  });
});

describe('steps.failed@1', () => {
  it('is not applicable with no attempt and no redo', () => {
    expect(stepsFailed.run(viewOf()).status).toBe('not_applicable');
  });

  it('passes on first runs and send-backs', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', trigger: { trigger: 'first' } }),
        attemptOf(
          {
            activityType: 'developer',
            activityRecordId: 'dev-2',
            trigger: { trigger: 'send_back' },
          },
          10,
        ),
      ],
    });
    expect(stepsFailed.run(view).status).toBe('pass');
  });

  it('fails on a failure, a resume, a Temporal retry and a redo, naming trigger and error', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          status: 'failed',
          errorMessage: 'cap reached\nbefore submit',
        }),
        attemptOf(
          {
            activityType: 'developer',
            activityRecordId: 'dev-2',
            trigger: { trigger: 'resume', previousError: 'cap reached' },
          },
          10,
        ),
        attemptOf({ activityType: 'code_review', attemptNumber: 2 }, 20),
      ],
      redos: [
        { number: 1, label: 'Solution design', requestedBy: 'auth0|ada', outcome: 'applied' },
      ],
    });
    const result = stepsFailed.run(view);
    expect(result.findings).toEqual([
      expect.objectContaining({ category: 'step_failed', step: 'developer', key: 'failed' }),
      expect.objectContaining({ category: 'step_rerun', step: 'developer', key: 'resume' }),
      expect.objectContaining({ category: 'step_retried', step: 'code_review', key: 'retry' }),
      expect.objectContaining({ category: 'redo_requested', step: 'Solution design', key: 'redo' }),
    ]);
    expect(result.findings[0]?.title).toBe('developer failed: cap reached before submit');
    expect(result.findings[1]?.title).toContain('after: cap reached');
  });
});

describe('steps.overran@1', () => {
  it('is not applicable when no attempt ended', () => {
    expect(
      stepsOverran.run(
        viewOf({ attempts: [attemptOf({ activityType: 'developer', completedAt: null })] }),
      ).status,
    ).toBe('not_applicable');
  });

  it('passes within the window, its ticket wait left out', () => {
    // 60 minutes wall, 30 of them waiting on a person: 30 minutes of work.
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'solution_architect', tickets: [ticketOf()] }, 0, 60)],
    });
    expect(stepsOverran.run(view).status).toBe('pass');
  });

  it('fails past 45 minutes of work', () => {
    const view = viewOf({ attempts: [attemptOf({ activityType: 'developer' }, 0, 50)] });
    const result = stepsOverran.run(view);
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'step_overran',
        step: 'developer',
        key: 'window',
        severity: 'minor',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('50 minutes');
  });
});

describe('steps.overran@2', () => {
  const KEY = 'workflow.agentStep.startToCloseTimeoutMs';
  const MINUTE = 60_000;

  // A developer attempt that worked `ms` from 10:00, in a CR whose row holds `snapshot` (left out
  // of the row when undefined).
  function viewWorking(ms: number, snapshot?: Record<string, unknown> | null) {
    return viewOf({
      cr: {
        id: 'cr-1',
        startedAt: at(0),
        ...(snapshot !== undefined && { settingsSnapshot: snapshot }),
      },
      attempts: [
        attemptOf({
          activityType: 'developer',
          startedAt: at(0),
          completedAt: new Date(Date.parse(at(0)) + ms).toISOString(),
        }),
      ],
    });
  }

  it('is not applicable when no attempt ended', () => {
    expect(
      stepsOverranFrozenWindow.run(
        viewOf({ attempts: [attemptOf({ activityType: 'developer', completedAt: null })] }),
      ).status,
    ).toBe('not_applicable');
  });

  it('names the window at the default in its title', () => {
    expect(stepsOverranFrozenWindow.id).toBe('steps.overran@2');
    expect(stepsOverranFrozenWindow.severity).toBe('advisory');
    expect(stepsOverranFrozenWindow.title).toBe(
      'No attempt worked longer than 75% of its step timeout (90 minutes at the default)',
    );
  });

  it('judges by 75% of the frozen 2-hour default: 90 minutes, the finding naming it', () => {
    const within = stepsOverranFrozenWindow.run(viewWorking(89 * MINUTE, { [KEY]: 7_200_000 }));
    expect(within).toMatchObject({ status: 'pass', metrics: { windowMs: 90 * MINUTE } });
    const past = stepsOverranFrozenWindow.run(viewWorking(100 * MINUTE, { [KEY]: 7_200_000 }));
    expect(past.status).toBe('fail');
    expect(past.findings).toEqual([
      expect.objectContaining({
        category: 'step_overran',
        step: 'developer',
        key: 'window',
        severity: 'minor',
        title:
          'developer worked 100 minutes, past its 90-minute window (75% of the 120-minute step timeout)',
      }),
    ]);
  });

  it('judges by 75% of an override: a 4-hour timeout gives a 3-hour window', () => {
    const snapshot = { [KEY]: 4 * 60 * MINUTE };
    const within = stepsOverranFrozenWindow.run(viewWorking(150 * MINUTE, snapshot));
    expect(within).toMatchObject({ status: 'pass', metrics: { windowMs: 180 * MINUTE } });
    const past = stepsOverranFrozenWindow.run(viewWorking(200 * MINUTE, snapshot));
    expect(past.findings.map((f) => f.title)).toEqual([
      'developer worked 200 minutes, past its 180-minute window (75% of the 240-minute step timeout)',
    ]);
    // @1 would call the 150 minutes an overrun; @2 under this CR's timeout does not.
    expect(stepsOverran.run(viewWorking(150 * MINUTE, snapshot)).status).toBe('fail');
  });

  it.each([
    ['a snapshot without the key', { 'planning.other': 3 }],
    ['an empty snapshot', {}],
    ['a null snapshot', null],
    ['a row with no snapshot column', undefined],
    ['a stored value the declaration refuses (below its minimum)', { [KEY]: 60_000 }],
  ])('falls back to the code default on %s', (_label, snapshot) => {
    const result = stepsOverranFrozenWindow.run(viewWorking(100 * MINUTE, snapshot));
    expect(result.metrics).toEqual({ windowMs: 90 * MINUTE });
    expect(result.findings[0]?.title).toContain('90-minute window (75% of the 120-minute');
  });

  it('falls back to the code default with no CR row', () => {
    const view = { ...viewWorking(100 * MINUTE), cr: null };
    expect(stepsOverranFrozenWindow.run(view).metrics).toEqual({ windowMs: 90 * MINUTE });
  });

  it.each([
    ['the default', undefined, 90 * MINUTE],
    ['an override', { [KEY]: 4 * 60 * MINUTE }, 180 * MINUTE],
  ])('passes exactly at the window and fails one millisecond past it, under %s', (_label, snapshot, window) => {
    expect(stepsOverranFrozenWindow.run(viewWorking(window, snapshot)).status).toBe('pass');
    const over = stepsOverranFrozenWindow.run(viewWorking(window + 1, snapshot));
    expect(over.status).toBe('fail');
    expect(over.findings[0]?.evidence).toEqual([
      expect.objectContaining({ note: `worked ${String(window + 1)} ms` }),
    ]);
  });

  it('leaves the ticket wait out of the work, as @1 does', () => {
    // 120 minutes wall, 30 of them waiting on a person: 90 minutes of work, at the window.
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'developer', tickets: [ticketOf()] }, 0, 120)],
    });
    expect(stepsOverranFrozenWindow.run(view).status).toBe('pass');
  });

  it('gives the same result twice on the same view (rule.rule-checks-are-pure)', () => {
    const view = viewWorking(100 * MINUTE, { [KEY]: 7_200_000 });
    expect(stepsOverranFrozenWindow.run(view)).toEqual(stepsOverranFrozenWindow.run(view));
  });
});

describe('tickets.waited@1', () => {
  it('is not applicable with no ticket', () => {
    expect(
      ticketsWaited.run(viewOf({ attempts: [attemptOf({ activityType: 'developer' })] })).status,
    ).toBe('not_applicable');
  });

  it('passes when every ticket was answered within a day', () => {
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'solution_architect', tickets: [ticketOf()] })],
    });
    expect(ticketsWaited.run(view).status).toBe('pass');
  });

  it('fails on a ticket that waited past a day, or never was answered by the record', () => {
    const view = viewOf({
      asOf: '2026-10-08T10:00:00.000Z',
      attempts: [
        attemptOf(
          {
            activityType: 'solution_architect',
            completedAt: null,
            tickets: [ticketOf({ resolvedAt: null, status: 'pending' })],
          },
          0,
          5,
        ),
      ],
    });
    const result = ticketsWaited.run(view);
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'ticket_waited',
        step: 'solution_architect',
        key: 'user_session',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('never resolved');
  });
});

describe('cost.unpriced@1', () => {
  it('is not applicable when no model ran', () => {
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'close_cr', sessions: [sessionOf({ model: null })] })],
    });
    expect(costUnpriced.run(view).status).toBe('not_applicable');
  });

  it('passes when billed sessions are priced, and only counts subscription runs with no price', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          sessions: [
            sessionOf({ provider: 'openrouter', apiCostUsd: '0.0012000000' }),
            sessionOf({ id: 'session-2', apiCostUsd: null }),
            sessionOf({
              id: 'session-3',
              harness: 'codex',
              apiCostUsd: null,
              metadata: { subscription: { harness: 'codex', model: 'gpt-5' } },
            }),
          ],
        }),
      ],
    });
    expect(costUnpriced.run(view)).toEqual({
      status: 'pass',
      findings: [],
      metrics: { unpriced: 0, unpricedSubscriptionSessions: 2 },
    });
  });

  it('fails on a session on a billed route with no price, keyed by its route', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          sessions: [
            sessionOf({ provider: 'splash', model: 'qwen3.8', harness: 'dsh', apiCostUsd: null }),
          ],
        }),
      ],
    });
    expect(costUnpriced.run(view).findings).toEqual([
      expect.objectContaining({
        category: 'cost_unpriced',
        step: 'developer',
        key: 'splash/qwen3.8',
      }),
    ]);
  });
});

describe('subscriptions.failovers@1', () => {
  it('is not applicable when nothing ran on a subscription', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', sessions: [sessionOf({ provider: 'splash' })] }),
      ],
    });
    expect(subscriptionsFailovers.run(view).status).toBe('not_applicable');
  });

  it('passes when no run failed over', () => {
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'developer', sessions: [sessionOf()] })],
    });
    expect(subscriptionsFailovers.run(view).status).toBe('pass');
  });

  it('fails naming from, to and why', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'code_review',
          sessions: [
            sessionOf({
              harness: 'grok',
              model: 'grok-5',
              metadata: {
                subscription: {
                  link: 1,
                  harness: 'grok',
                  model: 'grok-5',
                  family: 'xai',
                  skipped: [],
                  failedOverFrom: {
                    link: 0,
                    harness: 'codex',
                    model: 'gpt-5',
                    errorClass: 'quota_exhausted',
                  },
                },
              },
            }),
          ],
        }),
      ],
    });
    const [finding] = subscriptionsFailovers.run(view).findings;
    expect(finding).toMatchObject({
      category: 'subscription_failover',
      step: 'code_review',
      key: 'codex/gpt-5>grok/grok-5:quota_exhausted',
    });
    expect(finding?.title).toBe(
      'code_review failed over from codex/gpt-5 to grok/grok-5 (quota_exhausted)',
    );
  });
});

describe('record.gaps@1', () => {
  it('has a gap list on every record, so it always applies; expected gaps are only counted', () => {
    const view = viewOf({
      gaps: [
        {
          role: 'transcripts/developer-rec#1',
          kind: 'transcript',
          reason: 'null_agent',
          expected: true,
        },
      ],
    });
    expect(recordGaps.run(view)).toEqual({
      status: 'pass',
      findings: [],
      metrics: { expected: 1, unexpected: 0 },
    });
  });

  it('fails on an unexpected gap, on the step whose part it is', () => {
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'developer' })],
      gaps: [
        {
          role: 'transcripts/developer-rec#1/session-1/x.jsonl',
          kind: 'transcript',
          reason: 'unreadable',
          expected: false,
        },
        { role: 'logs', kind: 'logs', reason: 'unavailable', expected: false, detail: 'loki down' },
      ],
    });
    const result = recordGaps.run(view);
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'record_gap',
        step: 'developer',
        key: 'transcript:unreadable',
      }),
      expect.objectContaining({ category: 'record_gap', step: 'logs', key: 'logs:unavailable' }),
    ]);
  });
});

describe('steps.stepped_in@1', () => {
  // The `step_ins` part's rows, as Prisma's `StepIn` writes them.
  const STEER = {
    id: 'si-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-sa-1',
    stepKey: 'design--solution_architect/cycle-1',
    phaseId: null,
    mode: 'steer',
    requestedBy: 'auth0|ann',
    conversationId: 'conv-1',
    outcome: 'carried_on',
    requestedAt: at(10),
    stoppedAt: at(11),
    endedAt: null,
    stopWaitMs: 60_000,
    carryOnMessage: 'Use the existing table.',
    carriedOnBy: 'auth0|ann',
    carriedOnAt: at(17),
    carryOnRecordId: 'rec-sa-2',
    carryOnResumed: true,
  };
  const COPY = {
    ...STEER,
    id: 'si-2',
    mode: 'copy',
    requestedBy: 'auth0|bo',
    outcome: 'closed',
    requestedAt: at(20),
    stoppedAt: null,
    endedAt: at(30),
    stopWaitMs: null,
    carryOnMessage: null,
    carriedOnBy: null,
    carriedOnAt: null,
    carryOnRecordId: null,
    carryOnResumed: null,
  };

  it('is not applicable when nobody stepped in', () => {
    expect(stepsSteppedIn.run(viewOf())).toMatchObject({
      status: 'not_applicable',
      findings: [],
      rows: [],
    });
  });

  it('a row per step-in — stop wait, talk before the carry-on, resumed — and never a finding', () => {
    const result = stepsSteppedIn.run(viewOf({ stepIns: [STEER, COPY] }));
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(result.metrics).toEqual({ stepIns: 2, carriedOn: 1, copies: 1 });
    expect(result.rows).toEqual([
      {
        stepInId: 'si-1',
        activityRecordId: 'rec-sa-1',
        activityType: 'solution_architect',
        phaseId: null,
        mode: 'steer',
        by: 'auth0|ann',
        outcome: 'carried_on',
        requestedAt: at(10),
        stopWaitMs: 60_000,
        chatMs: 6 * 60_000,
        carriedOn: true,
        resumed: true,
        carryOnRecordId: 'rec-sa-2',
      },
      {
        stepInId: 'si-2',
        activityRecordId: 'rec-sa-1',
        activityType: 'solution_architect',
        phaseId: null,
        mode: 'copy',
        by: 'auth0|bo',
        outcome: 'closed',
        requestedAt: at(20),
        stopWaitMs: null,
        chatMs: null,
        carriedOn: false,
        resumed: null,
        carryOnRecordId: null,
      },
    ]);
  });

  it('a steer that never carried on talks until it ended; a row it cannot read is left out', () => {
    const superseded = {
      ...STEER,
      outcome: 'superseded',
      carriedOnAt: null,
      carryOnResumed: null,
      endedAt: at(41),
    };
    const result = stepsSteppedIn.run(viewOf({ stepIns: [superseded, { id: 'si-broken' }] }));
    expect(result.rows).toEqual([
      expect.objectContaining({ stepInId: 'si-1', chatMs: 30 * 60_000, carriedOn: false }),
    ]);
  });
});
