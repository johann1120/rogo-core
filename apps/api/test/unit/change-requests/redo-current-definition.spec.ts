// A redo on today's CR definition (`currentDefinition`): which table it takes, and when it refuses.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type IAgentService,
  registerAgentService,
  resetAgentService,
} from '../../../src/agent-execution/core/ports/AgentService.port.js';
import {
  registerEffectiveAgentResolver,
  resetEffectiveAgentResolver,
} from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { FlowRefusedError } from '../../../src/change-requests/core/doer-flows/shared/refused.js';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { WorkflowDefinitionRow } from '../../../src/change-requests/core/domain/workflow.js';
import {
  buildDefaultDefinition,
  CodeWorkflowDefinitionService,
} from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { currentDefinitionFor } from '../../../src/change-requests/core/pipeline/redo/current-definition.js';
import { isRedoRefusal } from '../../../src/change-requests/core/pipeline/redo/refusal.js';
import {
  registerWorkflowDefinitionService,
  resetWorkflowDefinitionService,
} from '../../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type {
  Agent,
  ChangeRequest,
  ResolvedAssignment,
} from '../../../src/shared/core/domain/types.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { recordedFinalReviewDefinition } from '../../_helpers/final-review-gate.js';

const CR = { id: 'cr-1', repositoryId: 'repo-1' } as ChangeRequest;

function flowOf(cr: WorkflowDefinitionRow) {
  const gate = cr.steps.find(
    (step) => step.kind === 'gate_cycle' && step.config.levelId === 'detailed_design',
  );
  return gate?.kind === 'gate_cycle' ? gate.config.doerFlow : undefined;
}

function developerFlowOf(phase: WorkflowDefinitionRow) {
  const gate = phase.steps.find(
    (step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'developer',
  );
  if (gate?.kind !== 'gate_cycle') throw new Error('the phase table has a developer gate');
  return gate.config.doerFlow;
}
const FINAL_REVIEW = 'cr/default-cr-10';

// The default tables with `change` applied to the CR table, as one frozen before it changed (its
// phase table marked so a test can tell it from today's).
function frozenWith(
  change: (cr: WorkflowDefinitionRow) => WorkflowDefinitionRow,
): RecordedDefinition {
  const snapshot = {
    cr: change(buildDefaultDefinition('cr')),
    phase: { ...buildDefaultDefinition('phase'), version: 0 },
  };
  return { ...snapshot, hash: hashDefinitions(snapshot) };
}

function renamed(stepIndex: number) {
  return (cr: WorkflowDefinitionRow): WorkflowDefinitionRow => ({
    ...cr,
    steps: cr.steps.map((step) =>
      step.stepIndex === stepIndex ? { ...step, id: `${step.id}-old` } : step,
    ),
  });
}

// The final review as it was frozen before it sent fixes to the developer.
function oldFinalReview(cr: WorkflowDefinitionRow): WorkflowDefinitionRow {
  return {
    ...cr,
    steps: cr.steps.map((step) =>
      step.stepIndex === 10 && step.kind === 'gate_cycle'
        ? { ...step, config: { ...step.config, producerActivityType: 'cr_reviewer' } }
        : step,
    ),
  };
}

function twoValidatorMergeGate(cr: WorkflowDefinitionRow): WorkflowDefinitionRow {
  return {
    ...cr,
    steps: cr.steps.map((step) =>
      step.stepIndex === 10 && step.kind === 'gate_cycle'
        ? {
            ...step,
            config: {
              ...step.config,
              validatorActivityTypes: ['local_verification', 'cr_reviewer'],
            },
          }
        : step,
    ),
  };
}

const SEATS = new Map<string, Partial<Agent>>();

function assign(activityType: string, agent: Partial<Agent>) {
  SEATS.set(activityType, agent);
}

function registerSeats() {
  SEATS.clear();
  for (const type of [
    'detailed_design_review_l1',
    'detailed_design_review_l2',
    'detailed_design_review_l3',
  ])
    assign(type, { id: 'reviewer', type: 'model', mode: 'headless' });
  assign('detailed_design', { id: 'designer', type: 'model', mode: 'headless' });
  for (const type of ['code_review_l1', 'code_review_l2', 'code_review_l3'])
    assign(type, { id: 'reviewer', type: 'model', mode: 'headless' });
  assign('developer', { id: 'coder', type: 'model', mode: 'headless' });
  registerEffectiveAgentResolver({
    resolve: ({ activityType }) => {
      const agentId = SEATS.get(activityType)?.id;
      return Promise.resolve(
        agentId === undefined
          ? null
          : ({ assignment: { agentId } } as unknown as ResolvedAssignment),
      );
    },
  });
  registerAgentService({
    findById: (id: string) =>
      Promise.resolve(
        ([...SEATS.values()].find((agent) => agent.id === id) ?? null) as Agent | null,
      ),
  } as unknown as IAgentService);
}

beforeEach(() => {
  registerSeats();
  registerWorkflowDefinitionService(new CodeWorkflowDefinitionService());
  registerSettings(new FakeSettings());
  registerFrozenSettings(new FakeFrozenSettings());
});

afterEach(() => {
  resetEffectiveAgentResolver();
  resetAgentService();
  resetWorkflowDefinitionService();
  resetSettings();
  resetFrozenSettings();
});

describe('a redo on today’s definition', () => {
  it('from the final review: today’s CR table, the frozen phase table, a new hash', async () => {
    const frozen = frozenWith(oldFinalReview);
    const current = await currentDefinitionFor(CR, frozen, FINAL_REVIEW);
    if (isRedoRefusal(current)) throw new Error(current.says);
    const step10 = current.cr.steps.find((step) => step.stepIndex === 10);
    expect(step10?.kind === 'gate_cycle' && step10.config.producerActivityType).toBe('developer');
    expect(current.phase).toEqual(frozen.phase);
    expect(current.hash).not.toBe(frozen.hash);
    expect(current.hash).toBe(hashDefinitions({ cr: current.cr, phase: current.phase }));
  });

  it('from a merge gate frozen with two validators: today’s, the checks alone', async () => {
    const frozen = frozenWith(twoValidatorMergeGate);
    const current = await currentDefinitionFor(CR, frozen, FINAL_REVIEW);
    if (isRedoRefusal(current)) throw new Error(current.says);
    const step10 = current.cr.steps.find((step) => step.stepIndex === 10);
    expect(step10?.id).toBe('default-cr-10');
    expect(step10?.kind === 'gate_cycle' && step10.config.validatorActivityTypes).toEqual([
      'local_verification',
    ]);
    expect(current.phase).toEqual(frozen.phase);
    expect(current.hash).not.toBe(frozen.hash);
  });

  it('refuses from the merge gate of a table frozen before the test decision: step 6 changed', async () => {
    const frozen = recordedFinalReviewDefinition();
    const current = await currentDefinitionFor(CR, frozen, 'cr/default-cr-9');
    expect(isRedoRefusal(current) && current.code).toBe('NO_SUCH_STEP');
    expect(isRedoRefusal(current) && current.says).toContain('changed a step before default-cr-9');
  });

  it('from the first step (a restart): today’s phase table too', async () => {
    const frozen = frozenWith(oldFinalReview);
    const current = await currentDefinitionFor(CR, frozen, 'cr/default-cr-1');
    if (isRedoRefusal(current)) throw new Error(current.says);
    expect(current.phase.version).not.toBe(0);
  });

  it('puts detailed design on review and fix, whatever the frozen table and settings say', async () => {
    const frozen = frozenWith(oldFinalReview);
    expect(flowOf(frozen.cr)).toBeUndefined();
    const frozenSettings = new FakeFrozenSettings();
    await frozenSettings.record(CR.id, {
      'review-and-ship.doerFlow.detailed_design': 'doer-reviewer',
    });
    registerFrozenSettings(frozenSettings);
    const current = await currentDefinitionFor(CR, frozen, 'cr/default-cr-1');
    if (isRedoRefusal(current)) throw new Error(current.says);
    expect(flowOf(current.cr)).toEqual({ name: 'doer-review-and-do' });
    const others = current.cr.steps.filter(
      (step) => step.kind === 'gate_cycle' && step.config.levelId !== 'detailed_design',
    );
    expect(others.length).toBeGreaterThan(0);
    for (const step of others)
      expect(step.kind === 'gate_cycle' && step.config.doerFlow).toBeUndefined();
  });

  it('puts a running change request’s developer on review and fix when it runs again from the first step, and leaves its recorded phase table to any later redo', async () => {
    const frozen = frozenWith(oldFinalReview);
    expect(developerFlowOf(frozen.phase)).toBeUndefined();
    const restarted = await currentDefinitionFor(CR, frozen, 'cr/default-cr-1');
    if (isRedoRefusal(restarted)) throw new Error(restarted.says);
    expect(developerFlowOf(restarted.phase)).toEqual({ name: 'doer-review-and-do' });
    const later = await currentDefinitionFor(CR, frozen, FINAL_REVIEW);
    if (isRedoRefusal(later)) throw new Error(later.says);
    expect(developerFlowOf(later.phase)).toBeUndefined();
  });

  it('keeps a person developer on the handoff when it runs again from the first step', async () => {
    assign('developer', { id: 'person', type: 'human', mode: null });
    const restarted = await currentDefinitionFor(CR, frozenWith(oldFinalReview), 'cr/default-cr-1');
    if (isRedoRefusal(restarted)) throw new Error(restarted.says);
    expect(developerFlowOf(restarted.phase)).toBeUndefined();
  });

  it('refuses a redo whose assignments review and fix cannot run with, before any work', async () => {
    assign('detailed_design_review_l3', { id: 'person', type: 'human', mode: null });
    await expect(
      currentDefinitionFor(CR, frozenWith(oldFinalReview), 'cr/default-cr-1'),
    ).rejects.toThrow(FlowRefusedError);
    assign('detailed_design_review_l3', { id: 'designer', type: 'model', mode: 'headless' });
    await expect(
      currentDefinitionFor(CR, frozenWith(oldFinalReview), 'cr/default-cr-1'),
    ).rejects.toThrow(/second agent.*assurance level 3/);
  });

  it('refuses when a step before it changed', async () => {
    const current = await currentDefinitionFor(CR, frozenWith(renamed(3)), FINAL_REVIEW);
    expect(isRedoRefusal(current) && current.code).toBe('NO_SUCH_STEP');
  });

  it('refuses when today’s table has no such step', async () => {
    const current = await currentDefinitionFor(CR, frozenWith(renamed(10)), 'cr/default-cr-10-old');
    expect(isRedoRefusal(current) && current.code).toBe('NO_SUCH_STEP');
  });

  it('refuses a phase’s step', async () => {
    const current = await currentDefinitionFor(
      CR,
      frozenWith((cr) => cr),
      'phase:p-1/default-phase-1',
    );
    expect(isRedoRefusal(current) && current.code).toBe('NO_SUCH_STEP');
  });
});
