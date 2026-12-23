// `resume_alone_passes`'s outcome labels (_plans/jev/jev-pilots-implementation.md 4.3, 4.7): a
// park ended by a Resume, then `yes` when the run gets past its step and `no` when it parks again
// on the same (level, phase, stepIndex) first — on the seeded step tables, the pure rules and the
// consumer's half over the fakes.

import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  isPastStep,
  ParkOutcomes,
  resumedAt,
  resumeOutcome,
} from '../../../../src/change-requests/core/decide/park-triage/outcomes.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type LastPark,
  lastParkFromEvents,
} from '../../../../src/change-requests/core/domain/park.js';
import type { WorkflowEventType } from '../../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { EventLogRow } from '../../../../src/shared/core/domain/event-log.js';
import { FakeEventLogRepository } from '../../../../src/shared/core/ports/__fakes__/FakeEventLogRepository.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerEventLogRepository,
  resetEventLogRepository,
} from '../../../../src/shared/core/ports/EventLogRepository.port.js';

const CR = 'cr-1';
const PHASE = 'phase-row-2';
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };

let n = 0;
function row(
  eventType: WorkflowEventType,
  at: number,
  eventData: Record<string, unknown>,
  o: { eventId?: string; entityId?: string } = {},
): EventLogRow {
  n += 1;
  return {
    id: `row-${String(n)}`,
    ...(o.eventId !== undefined && { eventId: o.eventId }),
    eventType,
    changeRequestId: CR,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: o.entityId ?? CR,
    eventData,
    createdAt: new Date(at),
  };
}

const parked = (at: number, eventId: string, data: Record<string, unknown>, phase?: string) =>
  row(
    'cr.blocked',
    at,
    { blockKind: 'error', reason: 'x', ...data },
    {
      eventId,
      ...(phase !== undefined && { entityId: phase }),
    },
  );
const resumed = (at: number) =>
  row('cr.state.changed', at, {
    fromStatus: 'blocked',
    toStatus: 'planning',
    reason: 'resume from block',
  });
const started = (at: number, activityType: string, phaseId: string | null = null) =>
  row('cr.activity.started', at, { activityRecordId: `r-${String(at)}`, activityType, phaseId });
const completed = (
  at: number,
  activityType: string,
  status: string,
  phaseId: string | null = null,
) => row('cr.activity.completed', at, { activityType, phaseId, status });

function lastPark(event: EventLogRow): LastPark {
  const park = lastParkFromEvents(CR, [event]);
  if (park === null) throw new Error('no park');
  return park;
}

// release_planner's own step at the CR's level.
const P_PLAN = parked(1000, 'cr-cr-1:41', { stepIndex: 6, activityType: 'release_planner' });
// The design review gate at the CR's level.
const P_DESIGN_GATE = parked(1000, 'cr-cr-1:30', {
  stepIndex: 3,
  activityType: null,
  gate: { phaseId: null, producer: 'solution_architect' },
});
// The developer's step in a phase.
const P_DEVELOPER = parked(1000, 'cr-cr-1:90', { stepIndex: 1, activityType: 'developer' }, PHASE);

describe('resumedAt', () => {
  it('is the first move out of blocked after the park, when it is a Resume', () => {
    const park = lastPark(P_PLAN);
    expect(resumedAt(park, [resumed(900), resumed(2000), resumed(3000)])).toEqual(new Date(2000));
  });

  it.each([
    ['nothing has ended the park', []],
    [
      'a redo ended it',
      [
        row('cr.state.changed', 2000, {
          fromStatus: 'blocked',
          toStatus: 'design',
          reason: 'redo',
        }),
      ],
    ],
    [
      'an override ended it',
      [
        row('cr.state.changed', 2000, {
          fromStatus: 'blocked',
          toStatus: 'planning',
          reason: 'review gate overridden',
        }),
      ],
    ],
  ])('is null when %s', (_name, changes) => {
    expect(resumedAt(lastPark(P_PLAN), changes)).toBeNull();
  });
});

const past = (park: LastPark, event: EventLogRow) => isPastStep(CR, park, event, DEFINITION);

describe('isPastStep', () => {
  const plan = lastPark(P_PLAN);
  const gate = lastPark(P_DESIGN_GATE);
  const developer = lastPark(P_DEVELOPER);

  it('reads a CR step’s park', () => {
    expect(past(plan, started(2, 'release_planner'))).toBe(false);
    expect(past(plan, started(2, 'design_triage'))).toBe(false);
    expect(past(plan, started(2, 'plan_review_l1'))).toBe(true);
    expect(past(plan, started(2, 'developer', 'phase-row-1'))).toBe(true);
    expect(past(plan, completed(2, 'release_planner', 'success'))).toBe(true);
    expect(past(plan, completed(2, 'release_planner', 'failed'))).toBe(false);
    expect(past(plan, row('cr.workflow.completed', 2, {}))).toBe(true);
    expect(past(plan, row('cr.phase.completed', 2, {}, { entityId: PHASE }))).toBe(false);
  });

  it('reads a gate’s park: its producer and reviewers are still the gate', () => {
    expect(past(gate, started(2, 'solution_architect'))).toBe(false);
    expect(past(gate, started(2, 'design_review_l1'))).toBe(false);
    expect(past(gate, started(2, 'refutation'))).toBe(false);
    expect(past(gate, completed(2, 'design_review_l1', 'success'))).toBe(false);
    // The step after the design gate (08: the planner, no planning triage).
    expect(past(gate, started(2, 'detailed_design'))).toBe(true);
  });

  it('reads a phase step’s park', () => {
    expect(past(developer, started(2, 'developer', PHASE))).toBe(false);
    expect(past(developer, started(2, 'code_review_l1', PHASE))).toBe(true);
    expect(past(developer, started(2, 'developer', 'phase-row-3'))).toBe(true);
    expect(past(developer, started(2, 'local_verification'))).toBe(true);
    expect(past(developer, started(2, 'design_triage'))).toBe(false);
    expect(past(developer, row('cr.phase.completed', 2, {}, { entityId: PHASE }))).toBe(true);
    expect(past(developer, row('cr.phase.completed', 2, {}, { entityId: 'phase-row-3' }))).toBe(
      false,
    );
  });

  it('reads a later park as past the step, the same one as not', () => {
    expect(past(plan, parked(3, 'e', { stepIndex: 9, activityType: null }))).toBe(true);
    expect(past(plan, parked(3, 'e', { stepIndex: 6, activityType: 'release_planner' }))).toBe(
      false,
    );
  });
});

describe('resumeOutcome', () => {
  const plan = lastPark(P_PLAN);
  const outcome = (events: EventLogRow[]) => resumeOutcome(CR, plan, events, DEFINITION);
  const again = parked(3000, 'cr-cr-1:52', { stepIndex: 6, activityType: 'release_planner' });

  it('is parked_again when the next park is on the same step', () => {
    expect(outcome([resumed(2000), started(2100, 'release_planner'), again])).toBe('parked_again');
  });

  it('is passed when the run got past the step first', () => {
    expect(outcome([resumed(2000), started(2500, 'plan_review_l1'), again])).toBe('passed');
  });

  it('is null until the run says, and when the park was not resumed', () => {
    expect(outcome([resumed(2000), started(2100, 'release_planner')])).toBeNull();
    expect(outcome([started(2100, 'plan_review_l1')])).toBeNull();
  });

  it('reads a person’s wait on the step as neither', () => {
    const wait = parked(2500, 'w', {
      stepIndex: 6,
      activityType: 'release_planner',
      blockKind: 'human',
    });
    expect(outcome([resumed(2000), wait])).toBeNull();
    expect(outcome([resumed(2000), wait, again])).toBe('parked_again');
  });

  it('is null when the next park is an earlier step', () => {
    expect(
      outcome([
        resumed(2000),
        parked(3000, 'x', { stepIndex: 2, activityType: 'solution_architect' }),
      ]),
    ).toBeNull();
  });
});

describe('ParkOutcomes', () => {
  let store: InMemoryStore;
  let log: FakeDecisionLog;
  let outcomes: ParkOutcomes;

  async function asked(eventId: string): Promise<string> {
    const result = await log.claim({
      id: `d-${eventId}`,
      purpose: 'park_triage',
      questionVersion: 1,
      mode: 'advise',
      subject: { kind: 'park', key: eventId },
      clientId: null,
      customerId: null,
      repositoryId: null,
      changeRequestId: CR,
      correlationId: null,
      questions: [{ id: 'resume_alone_passes', kind: 'noul', instructions: 'Will it pass?' }],
      stateSummary: '',
      state: null,
      createdAt: new Date(1000),
    });
    return result.row.id;
  }

  function labelsOf(decisionId: string) {
    return [...log.labels.values()]
      .filter((l) => l.decisionId === decisionId)
      .map((l) => ({ q: l.questionId, source: l.source, value: l.value, by: l.labelledBy }));
  }

  beforeEach(() => {
    store = createInMemoryStore();
    log = new FakeDecisionLog();
    registerEventLogRepository(new FakeEventLogRepository(store));
    registerDecisionLog(log);
    registerChangeRequestService({
      readDefinition: () => Promise.resolve({ ...DEFINITION, hash: 'h' }),
    } as unknown as IChangeRequestService);
    outcomes = new ParkOutcomes({ logger: pino({ level: 'silent' }) });
  });

  afterEach(() => {
    resetEventLogRepository();
    resetDecisionLog();
    resetChangeRequestService();
  });

  it('never labels no once the step got past, even on a later park at the same step', async () => {
    const id = await asked('cr-cr-1:41');
    const again = parked(4000, 'cr-cr-1:52', { stepIndex: 6, activityType: 'release_planner' });
    store.eventLog.push(P_PLAN, resumed(2000), started(2600, 'plan_review_l1'));
    await outcomes.observe(again);
    expect(labelsOf(id).map((l) => l.value)).toEqual([true]);
  });

  it('labels nothing when a redo ended the park, or before the Resume, or with no decision', async () => {
    const id = await asked('cr-cr-1:41');
    store.eventLog.push(
      P_PLAN,
      row('cr.state.changed', 2000, { fromStatus: 'blocked', toStatus: 'design', reason: 'redo' }),
    );
    await outcomes.observe(started(2600, 'plan_review_l1'));
    expect(labelsOf(id)).toEqual([]);

    // A park nobody asked about (no row): nothing to label.
    store.eventLog.length = 0;
    store.eventLog.push(P_DESIGN_GATE, resumed(2000));
    await outcomes.observe(started(2600, 'planning_triage'));
    expect(log.labels.size).toBe(0);
  });

  it('answers the park before a person’s wait, never the wait', async () => {
    const id = await asked('cr-cr-1:41');
    const wait = parked(2500, 'cr-cr-1:47', {
      stepIndex: 6,
      activityType: 'release_planner',
      blockKind: 'human',
    });
    store.eventLog.push(P_PLAN, resumed(2000), wait);
    await outcomes.observe(wait);
    expect(labelsOf(id)).toEqual([]);
    await outcomes.observe(started(2600, 'plan_review_l1'));
    expect(labelsOf(id).map((l) => l.value)).toEqual([true]);
  });

  it('passes over the events that say nothing about a park', async () => {
    await asked('cr-cr-1:41');
    store.eventLog.push(P_PLAN, resumed(2000));
    await outcomes.observe(row('cr.gate.cycle.iterated', 2600, {}));
    expect(log.labels.size).toBe(0);
  });
});
