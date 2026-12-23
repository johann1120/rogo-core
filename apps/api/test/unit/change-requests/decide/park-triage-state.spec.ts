import { materializeCrFixture } from '../../../_helpers/projected-cr-fixture.js';
// Park triage's state builder (_plans/jev/jev-pilots-implementation.md 4.1, 4.7): which parks are
// triaged (the current one, by its event id; never a person's wait or a merge conflict), the legal
// actions computed in code (override only when the gate ran out of cycles), the questions
// (`error_class` only off a gate) and the state, on the seeded step tables.

import { describe, expect, it } from 'vitest';

import {
  legalActions,
  redoKey,
  redoLabel,
  redoStepOf,
  stepIndexOfActivity,
} from '../../../../src/change-requests/core/decide/park-triage/actions.js';
import {
  CAUSE,
  ERROR_CLASS,
  NEXT_ACTION,
  RESUME_ALONE_PASSES,
} from '../../../../src/change-requests/core/decide/park-triage/questions.js';
import {
  parkRequest,
  parkToTriage,
} from '../../../../src/change-requests/core/decide/park-triage/state.js';
import type { ParkFacts } from '../../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import { decidePurpose } from '../../../../src/change-requests/core/decide/purposes.js';
import {
  type ChoiceQuestion,
  questionProblems,
  withUnknownOption,
} from '../../../../src/change-requests/core/decide/types.js';
import { baseConflictReason } from '../../../../src/change-requests/core/domain/base-conflict.js';
import type { WorkflowEventType } from '../../../../src/change-requests/core/domain/workflow.js';
import type { ParkState } from '../../../../src/change-requests/core/next-actions/park.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { EventLogRow } from '../../../../src/shared/core/domain/event-log.js';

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

function intoBlocked(at: number): EventLogRow {
  return row('cr.state.changed', at, { fromStatus: 'design', toStatus: 'blocked' });
}

function facts(events: EventLogRow[], o: Partial<ParkFacts> = {}): ParkFacts {
  const fixture = {
    changeRequest: {
      id: CR,
      status: 'blocked',
      title: 'Pay by card',
      requirements: 'Take card payments at checkout.\n\n## Goal\nShip it.',
    },
    scope: { clientId: 'client-1', customerId: 'customer-1', repositoryId: 'repo-1' },
    events,
    records: [],
    definition: DEFINITION,
    phases: [{ id: PHASE, number: 2, name: 'Payments API', description: null }],
    ...o,
  };
  return {
    ...fixture,
    view: materializeCrFixture({
      crId: fixture.changeRequest.id,
      status: fixture.changeRequest.status,
      definition: fixture.definition,
      events: fixture.events,
      records: fixture.records,
      phases: fixture.phases.map((phase) => ({ ...phase, status: 'in_progress' })),
    }).view,
  };
}

const RELEASE_PLANNER_FAILED = [
  intoBlocked(1000),
  row(
    'cr.blocked',
    1100,
    {
      stepIndex: 7,
      activityType: 'release_planner',
      blockKind: 'error',
      reason: 'release_planner hit maxTurns before calling submit_release_plan',
    },
    { eventId: 'cr-cr-1:41' },
  ),
];

// mvp-rework 07 (design split): the release planner is step 7, after the detailed design (4) and
// its gate (5), each one more step to redo.
describe('which park is triaged', () => {
  it('triages the current park, named by its event id', () => {
    const found = parkToTriage(facts(RELEASE_PLANNER_FAILED), 'cr-cr-1:41');
    expect('skip' in found).toBe(false);
    if ('skip' in found) return;
    expect(found.park.eventId).toBe('cr-cr-1:41');
    expect(found.level).toBe('cr');
    expect(found.gatePark).toBe(false);
    expect(found.step?.stepIndex).toBe(7);
  });

  it('finds the current park when no event names it (the backstop)', () => {
    const found = parkToTriage(facts(RELEASE_PLANNER_FAILED));
    expect('skip' in found ? found.skip : found.park.eventId).toBe('cr-cr-1:41');
  });

  it('uses the checkpoint park identity even when an older event has no event id', () => {
    const current = facts([
      intoBlocked(1000),
      row('cr.blocked', 1100, { stepIndex: 6, blockKind: 'error', reason: 'x' }),
    ]);
    const found = parkToTriage(current);
    expect('skip' in found).toBe(false);
    if (!('skip' in found)) expect(found.park.eventId).toBe(current.view.state.park?.id);
  });

  it.each([
    [
      'a change request that is not blocked',
      facts(RELEASE_PLANNER_FAILED, {
        changeRequest: { id: CR, status: 'planning', title: 't', requirements: null },
      }),
      undefined,
      'no_current_park',
    ],
    [
      'a park older than the latest move into blocked (a person’s wait since)',
      facts([...RELEASE_PLANNER_FAILED, intoBlocked(2000)]),
      undefined,
      'no_current_park',
    ],
    [
      'an earlier park than the current one',
      facts(RELEASE_PLANNER_FAILED),
      'cr-cr-1:7',
      'not_current',
    ],
    [
      'a person’s wait',
      facts([
        intoBlocked(1000),
        row(
          'cr.blocked',
          1100,
          { stepIndex: 2, activityType: 'solution_architect', blockKind: 'human', reason: null },
          { eventId: 'cr-cr-1:9' },
        ),
      ]),
      undefined,
      'human_wait',
    ],
    [
      'a merge conflict with the target branch, at the final review',
      facts([
        intoBlocked(1000),
        row(
          'cr.blocked',
          1100,
          {
            stepIndex: 10,
            activityType: null,
            blockKind: 'error',
            reason: `cr_reviewer produced no verdict: ${baseConflictReason('develop', ['src/a.ts'])}`,
            gate: { phaseId: null, producer: 'cr_reviewer' },
          },
          { eventId: 'cr-cr-1:60' },
        ),
      ]),
      undefined,
      'merge_conflict',
    ],
    [
      'a change request with no frozen definition',
      facts(RELEASE_PLANNER_FAILED, { definition: null }),
      undefined,
      'no_definition',
    ],
  ])('skips %s', (_name, given, eventId, skip) => {
    expect(parkToTriage(given, eventId)).toEqual({ skip });
  });
});

describe('the legal actions', () => {
  it('offers Resume, and Redo of each step at the park’s level up to the parked one', () => {
    const found = parkToTriage(facts(RELEASE_PLANNER_FAILED));
    if ('skip' in found) throw new Error(found.skip);
    expect(found.actions.map((a) => a.key)).toEqual([
      'resume',
      'redo:1',
      'redo:2',
      'redo:3',
      'redo:4',
      'redo:5',
      'redo:6',
      'redo:7',
    ]);
  });

  it('offers Override exactly when the park policy offers it, including not converging before the cap', () => {
    const steps = DEFINITION.cr.steps;
    const current = facts(RELEASE_PLANNER_FAILED).view.state.park;
    if (current === null) throw new Error('no parked fixture');
    const state: ParkState = {
      changeRequestId: CR,
      generation: 1,
      park: {
        ...current,
        kind: 'gate_blocked',
        cause: { kind: 'person', code: 'not_converging' },
        cycle: 2,
        allowedInputs: ['resume', 'override', 'redo'],
      },
      gate: { producer: 'developer', phaseId: null, stepIndex: 3, closer: false },
      redo: null,
      stepInId: null,
    };
    expect(legalActions({ stepIndex: 3 }, steps, state).map((a) => a.key)).toContain('override');
    expect(
      legalActions({ stepIndex: 3 }, steps, {
        ...state,
        park: { ...state.park, allowedInputs: ['resume', 'redo'] },
      }).map((a) => a.key),
    ).not.toContain('override');
  });

  it('offers only Resume when the park names no step', () => {
    const current = facts(RELEASE_PLANNER_FAILED).view.state.park;
    if (current === null) throw new Error('no parked fixture');
    expect(
      legalActions({ stepIndex: null }, DEFINITION.cr.steps, {
        changeRequestId: CR,
        generation: 1,
        park: current,
        gate: null,
        redo: null,
        stepInId: null,
      }),
    ).toEqual([{ key: 'resume', kind: 'resume', step: null }]);
  });

  it('keys a redo by its step, at the park’s level or elsewhere', () => {
    expect(redoKey(5)).toBe('redo:5');
    expect(redoStepOf('redo:5')).toBe(5);
    expect(redoStepOf('resume')).toBeNull();
    expect(redoLabel({ phaseId: null }, { stepIndex: 2, phaseId: null })).toBe('redo:2');
    expect(redoLabel({ phaseId: PHASE }, { stepIndex: 1, phaseId: PHASE })).toBe('redo:1');
    expect(redoLabel({ phaseId: PHASE }, { stepIndex: 6, phaseId: null })).toBe('redo:cr:6');
    expect(redoLabel({ phaseId: null }, { stepIndex: 1, phaseId: 'phase-row-3' })).toBe(
      'redo:phase:phase-row-3:1',
    );
  });

  it('finds the step an activity runs in: its own, else the gate that hosts it', () => {
    const steps = DEFINITION.cr.steps;
    expect(stepIndexOfActivity(steps, 'solution_architect')).toBe(2);
    expect(stepIndexOfActivity(steps, 'design_review_l1')).toBe(3);
    expect(stepIndexOfActivity(steps, 'refutation')).toBeNull();
  });
});

const GATE_EXHAUSTED_IN_PHASE = [
  row('cr.state.changed', 1000, { fromStatus: 'implementation', toStatus: 'blocked' }),
  row(
    'cr.gate.max_cycles',
    1050,
    { producer: 'developer', passed: false, validators: ['code_review_l1'] },
    { entityId: PHASE },
  ),
  row(
    'cr.blocked',
    1100,
    {
      stepIndex: 2,
      activityType: null,
      blockKind: 'error',
      reason: 'gate cycle: 3 cycles exhausted with must-fix comments outstanding',
      gate: { phaseId: PHASE, producer: 'developer' },
    },
    { eventId: 'cr-cr-1:88', entityId: PHASE },
  ),
];

const REJECTION = {
  id: 'rec-review',
  phaseId: PHASE,
  activityType: 'code_review_l1',
  status: 'success',
  inputData: { parameters: { cycle: 3 } },
  outputData: {
    decision: 'rejected',
    payload: {
      summary: ['The push retry treats a rejection as a dropped connection.', 'And more.'],
    },
  },
  createdAt: new Date(1040),
};

describe('a gate park', () => {
  it('is a phase park on the phase definition, with Override, and no error_class', () => {
    const given = facts(GATE_EXHAUSTED_IN_PHASE, { records: [REJECTION] });
    const found = parkToTriage(given, 'cr-cr-1:88');
    if ('skip' in found) throw new Error(found.skip);
    expect(found.level).toBe('phase');
    expect(found.phase?.name).toBe('Payments API');
    expect(found.gatePark).toBe(true);
    expect(found.actions.map((a) => a.key)).toEqual(['redo:0', 'redo:1', 'redo:2', 'override']);
    const request = parkRequest(given, found, []);
    expect(request.questions.map((q) => q.id)).toEqual([CAUSE, NEXT_ACTION, RESUME_ALONE_PASSES]);
    expect(request.state['where']).toBe(
      'In phase 2 "Payments API", step 2: Code review (review gate: developer reviewed by code_review_l1, code_review_l2, code_review_l3, local_verification).',
    );
    expect(request.state['park_kind']).toBe(
      "A review gate of developer's work ran out of revise cycles with its reviewers' rejections outstanding.",
    );
    // The gate's last rejection, read through `rejectingReviews`, its summary first.
    expect(request.state['rejections']).toBe(
      'code_review_l1 sent it back:\n- The push retry treats a rejection as a dropped connection.\n  - And more.',
    );
  });

  it('reads a crashed gate’s rejections too, and offers no Override', () => {
    const crashed = [
      row('cr.state.changed', 1000, { fromStatus: 'implementation', toStatus: 'blocked' }),
      row(
        'cr.blocked',
        1100,
        {
          stepIndex: 2,
          activityType: null,
          blockKind: 'error',
          reason: 'local_verification produced no verdict: maxTurns',
          gate: { phaseId: PHASE, producer: 'developer' },
        },
        { eventId: 'cr-cr-1:90', entityId: PHASE },
      ),
    ];
    const given = facts(crashed, { records: [REJECTION] });
    const park = given.view.state.park;
    if (park === null) throw new Error('no crashed park');
    // Model the corrected producer permission, rather than the historical stale override.
    park.allowedInputs = ['resume', 'redo'];
    const found = parkToTriage(given);
    if ('skip' in found) throw new Error(found.skip);
    expect(found.actions.map((a) => a.key)).not.toContain('override');
    expect(parkRequest(given, found, []).state['park_kind']).toBe(
      "A review gate of developer's work stopped before it ran out of cycles: its producer or a reviewer failed.",
    );
    expect(parkRequest(given, found, []).state['rejections']).toContain('code_review_l1');
  });
});

describe('an error park', () => {
  it('asks all four questions, the error classes and the legal actions as options', () => {
    const given = facts(RELEASE_PLANNER_FAILED);
    const found = parkToTriage(given);
    if ('skip' in found) throw new Error(found.skip);
    const request = parkRequest(given, found, ['I read the plan.', 'Calling submit now.']);
    expect(request.questions.map((q) => q.id)).toEqual([
      CAUSE,
      NEXT_ACTION,
      ERROR_CLASS,
      RESUME_ALONE_PASSES,
    ]);
    expect(request.questions.length).toBeLessThanOrEqual(decidePurpose('park_triage').maxQuestions);
    // Valid as sent: `unknown` already among each Choice's options, no key repeated.
    const sent = request.questions.map((q) => (q.kind === 'choice' ? withUnknownOption(q) : q));
    expect(questionProblems(sent)).toEqual([]);
    const next = request.questions[1] as ChoiceQuestion;
    expect(next.options.map((o) => o.key)).toEqual([
      'resume',
      'redo:1',
      'redo:2',
      'redo:3',
      'redo:4',
      'redo:5',
      'redo:6',
      'redo:7',
      'ask_requester',
      'unknown',
    ]);
    const errors = request.questions[2] as ChoiceQuestion;
    expect(errors.options.map((o) => o.key)).toEqual([
      'exhausted',
      'rate_limited',
      'unreachable',
      'server_error',
      'timeout',
      'bad_request',
      'auth',
      'unknown',
    ]);
    expect(request.state).toEqual({
      park_reason: 'release_planner hit maxTurns before calling submit_release_plan',
      where: 'In the change request’s own steps, step 7: release_planner.',
      park_kind: 'The step failed while running release_planner.',
      brief_title: 'Pay by card',
      brief_goal: 'Take card payments at checkout.\n\n## Goal\nShip it.',
      last_turns: 'I read the plan.\n---\nCalling submit now.',
    });
  });

  it('keeps the reason’s tail and cuts a long brief', () => {
    const long = `${'x'.repeat(5000)} the end`;
    const given = facts(
      [
        intoBlocked(1000),
        row(
          'cr.blocked',
          1100,
          { stepIndex: 7, activityType: 'release_planner', blockKind: 'error', reason: long },
          { eventId: 'cr-cr-1:41' },
        ),
      ],
      {
        changeRequest: { id: CR, status: 'blocked', title: 't', requirements: 'y'.repeat(4000) },
      },
    );
    const found = parkToTriage(given);
    if ('skip' in found) throw new Error(found.skip);
    const { state } = parkRequest(given, found, []);
    expect(state['park_reason']?.endsWith(' the end')).toBe(true);
    expect(state['park_reason']?.length).toBe(2000);
    expect(state['brief_goal']?.length).toBe(1500);
    expect(state['last_turns']).toBeUndefined();
  });
});
