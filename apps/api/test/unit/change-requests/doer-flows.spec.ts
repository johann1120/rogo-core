import { describe, expect, it } from 'vitest';
import {
  type FlowSeatsPorts,
  flowSeatsAt,
  flowSeatsFor,
} from '../../../src/agent-execution/core/assignments/flow-seats.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import { reviewNoteOwners } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/evidence.js';
import { reviewSession } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/session.js';
import type {
  LevelSeats,
  SeatAgent,
} from '../../../src/change-requests/core/doer-flows/shared/flow.js';
import { FlowRefusedError } from '../../../src/change-requests/core/doer-flows/shared/refused.js';
import { doerFlowOf } from '../../../src/change-requests/core/doer-flows/shared/registry.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  declaredFlowOf,
  type FlowWiring,
  withGateSettings,
} from '../../../src/change-requests/core/pipeline/gate-settings.js';
import { statedClaimsOf } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { submittedRevisionOf } from '../../../src/change-requests/core/structured-contract/review-revision.js';
import { DETAILED_DESIGN_REVIEW_EVIDENCE } from '../../../src/platform/core/domain/settings/review-and-ship.js';
import type { Agent, ResolvedAssignment } from '../../../src/shared/core/domain/types.js';

describe('doer flows', () => {
  it('keeps the classic policy for historical rows and review-only gates', () => {
    expect(doerFlowOf()).toBe(doerFlowOf({ name: 'doer-reviewer' }));
  });
});

const REVIEW_AND_FIX = 'doer-review-and-do' as const;
const flowOf = (levelId: string) => (levelId === 'detailed_design' ? REVIEW_AND_FIX : undefined);
const noFlow = (): undefined => {
  return;
};
const flowAt = (settings: Record<string, unknown> | null) =>
  gatesOf(settings).find((gate) => gate.levelId === 'detailed_design')?.doerFlow;
const agent = (agentId: string, headless = true): SeatAgent => ({ agentId, headless });
const seatsAt = (
  level: 1 | 2 | 3,
  reviewer: SeatAgent | null,
  designers: (SeatAgent | null)[],
): LevelSeats => ({ level, reviewer, designers });

function gatesOf(settings: Record<string, unknown> | null, wiring?: FlowWiring) {
  return withGateSettings(
    buildDefaultDefinition('cr'),
    settings,
    wiring ?? { flowOf },
  ).steps.flatMap((step) => (step.kind === 'gate_cycle' ? [step.config] : []));
}

function phaseFlows(seats: LevelSeats[]) {
  return withGateSettings(buildDefaultDefinition('phase'), null, {
    seatsOf: () => seats,
  }).steps.flatMap((step) =>
    step.kind === 'gate_cycle' && step.config.doerFlow !== undefined
      ? [step.config.doerFlow.name]
      : [],
  );
}

describe('the flow a level names', () => {
  it('goes on that level’s gate alone, and no setting selects it', () => {
    const named = (gates: ReturnType<typeof gatesOf>) =>
      gates.filter((gate) => gate.doerFlow).map((gate) => [gate.levelId, gate.doerFlow]);
    expect(named(gatesOf(null))).toEqual([['detailed_design', { name: REVIEW_AND_FIX }]]);
    expect(named(gatesOf({ 'review-and-ship.doerFlow.detailed_design': 'doer-reviewer' }))).toEqual(
      [['detailed_design', { name: REVIEW_AND_FIX }]],
    );
    expect(named(gatesOf(null, { flowOf: noFlow }))).toEqual([]);
    expect(named(gatesOf(null, { flowOf: () => 'doer-reviewer' }))).toEqual([]);
  });

  it('is review and fix for detailed design as declared, and nothing puts the handoff back', () => {
    expect(declaredFlowOf('detailed_design')).toBe(REVIEW_AND_FIX);
    expect(declaredFlowOf('developer')).toBe(REVIEW_AND_FIX);
    expect(['architect', 'planner'].map((level) => declaredFlowOf(level))).toEqual([
      undefined,
      undefined,
    ]);
    const definition = structuredClone(buildDefaultDefinition('cr'));
    for (const step of definition.steps)
      if (step.kind === 'gate_cycle' && step.config.levelId === 'detailed_design')
        step.config.doerFlow = { name: 'doer-reviewer' };
    const settings = {
      'review-and-ship.doerFlow.detailed_design': 'doer-reviewer',
      'review-and-ship.sessions.detailed_design.reviewer': 'resume',
    };
    const flows = withGateSettings(definition, settings).steps.flatMap((step) =>
      step.kind === 'gate_cycle' ? [[step.config.levelId, step.config.doerFlow?.name]] : [],
    );
    expect(flows.filter(([, name]) => name !== undefined)).toEqual([
      ['detailed_design', REVIEW_AND_FIX],
    ]);
  });

  it('freezes the evidence switch on the same step, off unless set', () => {
    expect(flowAt({ [DETAILED_DESIGN_REVIEW_EVIDENCE.key]: true })).toEqual({
      name: REVIEW_AND_FIX,
      evidence: true,
    });
    expect(flowAt({ [DETAILED_DESIGN_REVIEW_EVIDENCE.key]: false })).toEqual({
      name: REVIEW_AND_FIX,
    });
    expect(flowAt({ [DETAILED_DESIGN_REVIEW_EVIDENCE.key]: 'yes' })).toEqual({
      name: REVIEW_AND_FIX,
    });
    expect(DETAILED_DESIGN_REVIEW_EVIDENCE).toMatchObject({
      default: false,
      effect: 'change_request',
      scopes: ['global', 'customer', 'repository'],
    });
  });

  it('gives the evidence switch only to a level that declares independent evidence', () => {
    const developer = withGateSettings(buildDefaultDefinition('phase'), {
      [DETAILED_DESIGN_REVIEW_EVIDENCE.key]: true,
    }).steps.flatMap((step) =>
      step.kind === 'gate_cycle' && step.config.levelId === 'developer'
        ? [step.config.doerFlow]
        : [],
    );
    expect(developer).toEqual([{ name: REVIEW_AND_FIX }]);
  });

  it('refuses a gate with more than one reviewer on a turn', () => {
    const copy = structuredClone(buildDefaultDefinition('cr'));
    for (const step of copy.steps)
      if (step.kind === 'gate_cycle' && step.config.levelId === 'detailed_design') {
        step.config.validatorsByLevel?.[3].push('extra');
        step.config.validatorRoles = { ...step.config.validatorRoles, extra: 'reviewer' };
      }
    expect(() => withGateSettings(copy, null, { flowOf })).toThrow(FlowRefusedError);
  });

  it.each([
    ['no reviewer assigned', seatsAt(2, null, [agent('D')])],
    ['a person as the reviewer', seatsAt(3, agent('R', false), [agent('D')])],
    ['the reviewer’s own agent as the only designer', seatsAt(1, agent('R'), [agent('R'), null])],
    ['a person designer with no agent below', seatsAt(3, agent('R'), [agent('P', false), null])],
  ])('refuses %s before any work starts', (_, seats) => {
    const start = () => gatesOf(null, { flowOf, seatsOf: () => [seats] });
    expect(start).toThrow(FlowRefusedError);
    expect(start).toThrow(`assurance level ${String(seats.level)}`);
  });

  it('keeps the handoff at the developer level when its developer is a person, and refuses that at the design level', () => {
    const person = [seatsAt(1, agent('R'), [agent('P', false)])];
    expect(phaseFlows(person)).toEqual([]);
    expect(phaseFlows([seatsAt(1, agent('R'), [agent('D')])])).toEqual([REVIEW_AND_FIX]);
    expect(() => gatesOf(null, { flowOf, seatsOf: () => person })).toThrow(FlowRefusedError);
  });

  it('runs with one agent, a panel’s consolidator and a person as the designer', () => {
    const levels = [
      seatsAt(1, agent('R'), [agent('D'), agent('D')]),
      seatsAt(2, agent('R'), [agent('consolidator'), agent('consolidator')]),
      seatsAt(3, agent('R'), [agent('person', false), agent('D'), agent('D'), agent('D')]),
    ];
    expect(() => gatesOf(null, { flowOf, seatsOf: () => levels })).not.toThrow();
    const flow = doerFlowOf({ name: REVIEW_AND_FIX });
    const [single, panel, person] = levels;
    if (!single || !panel || !person) throw new Error('three levels');
    const byReviewer = { reviewer: 'review', assignment: 'review' };
    const byDesigner = { reviewer: 'review', assignment: 'design' };
    expect(
      [byReviewer, byDesigner, byReviewer].map((turn) => flow.actor(turn, single)?.agentId),
    ).toEqual(['R', 'D', 'R']);
    expect(flow.actor(byDesigner, panel)?.agentId).toBe('consolidator');
    expect(flow.actor(byDesigner, person)).toEqual(agent('D'));
    expect(doerFlowOf().actor(byReviewer, single)).toBeNull();
  });
});

describe('the seats a flow is checked against', () => {
  const rows = new Map<string, string>([
    ['detailed_design:3', 'person'],
    ['detailed_design:', 'consolidator'],
    ['detailed_design_review_l3:', 'R'],
  ]);
  const modes = new Map([
    ['person', 'user_session'],
    ['consolidator', 'headless'],
    ['R', 'headless'],
  ]);
  const ports: FlowSeatsPorts = {
    effectiveAgents: {
      resolve: ({ activityType, assuranceLevel }) => {
        const agentId =
          rows.get(`${activityType}:${String(assuranceLevel ?? '')}`) ??
          rows.get(`${activityType}:`);
        return Promise.resolve(
          agentId === undefined
            ? null
            : ({ assignment: { agentId } } as unknown as ResolvedAssignment),
        );
      },
    },
    agents: {
      findById: (id) => Promise.resolve({ id, mode: modes.get(id) ?? null } as unknown as Agent),
    },
  };
  const gate = {
    producer: 'detailed_design',
    reviewerGroups: [['l1'], ['l2'], ['detailed_design_review_l3']],
    onExhausted: 'block',
  };
  const scope = { repositoryId: 'repo', changeRequestId: 'cr' };

  it('reads the reviewer at its level and the designer from that level down', async () => {
    expect(await flowSeatsAt(gate, 3, scope, ports)).toEqual({
      level: 3,
      reviewer: agent('R'),
      designers: [
        agent('person', false),
        agent('consolidator'),
        agent('consolidator'),
        agent('consolidator'),
      ],
    });
    const seats = await flowSeatsFor(gate, scope, ports);
    expect(seats.map((level) => [level.level, level.reviewer])).toEqual([
      [1, null],
      [2, null],
      [3, agent('R')],
    ]);
    const told = await flowSeatsAt(
      { ...gate, reviewerGroups: [['detailed_design_review_l3']] },
      undefined,
      scope,
      ports,
    );
    expect(told).toEqual({ level: null, reviewer: agent('R'), designers: [agent('consolidator')] });
  });
});

const review = (id: string, recordId: string, status = 'asked') => ({
  id,
  status,
  inputData: { reviewed: { recordId }, flowTurn: { role: 'review' } },
});

it('carries notes only from the published revision and questions on these two deliveries', () => {
  expect(
    reviewNoteOwners(
      [
        review('old', 'other'),
        review('asked', 'first'),
        review('stale', 'first', 'failed'),
        review('fix', 'first', 'success'),
        {
          id: 'second',
          status: 'success',
          inputData: { flowTurn: { role: 'publish', revisionId: 'fix' } },
        },
        review('resumed', 'second'),
      ],
      'second',
    ),
  ).toEqual(['asked', 'fix', 'resumed']);
});

describe('a reviewer’s fix states no review findings', () => {
  it('the fixing session reads no finding claims from a revision, and a verdict’s as before', () => {
    const comments = { create: () => Promise.reject(new Error('unused')) } as never;
    const owner = {
      authorType: 'agent' as const,
      authorId: 'agent',
      activityRecordId: 'record',
      changeRequestId: 'cr',
    };
    const combined = reviewSession(codeReviewContract, developerContract, comments, owner).contract;
    expect(
      statedClaimsOf(combined.reviewProtocol, submittedRevisionOf({ summary: ['Fixed.'] })),
    ).toEqual([]);
    expect(() =>
      statedClaimsOf(codeReviewContract.reviewProtocol, submittedRevisionOf({}) as never),
    ).toThrow();
    expect(statedClaimsOf(combined.reviewProtocol, { findings: [] })).toEqual([]);
  });
});
