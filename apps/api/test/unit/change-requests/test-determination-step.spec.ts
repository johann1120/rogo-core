import { describe, expect, it } from 'vitest';

import {
  parametersAtDepth,
  skippedAtDepth,
  skipSourceOf,
} from '../../../src/change-requests/core/domain/step-depth.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import {
  buildDefaultDefinition,
  buildDefinitionFrom,
} from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { crTarget, stepLabel } from '../../../src/change-requests/core/pipeline/redo/target.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { seedableBoundaries } from '../../../src/change-requests/core/seeds/boundaries.js';
import { plannerOutput } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { stopIndexOf } from '../../../src/change-requests/infrastructure/temporal/workflows/stop-point.js';
import {
  definitionsBeforeTestDetermination,
  legacyRow,
} from '../../_helpers/before-test-determination.js';

const definition = buildDefinitionFrom('cr', CR_STEPS);
const recorded = {
  cr: definition,
  phase: buildDefinitionFrom('phase', PHASE_STEPS),
  hash: 'a'.repeat(64),
};

const READS_THE_DECISION: ReadonlySet<number> = new Set([7, 8, 10]);

function stopsBefore(stopAfter: 'solution_architect' | 'detailed_design' | 'release_planner') {
  const position = stopIndexOf(definition.steps, stopAfter);
  return position === null ? null : definition.steps.at(position)?.stepIndex;
}

function row(stepIndex: number): WorkflowStepRow {
  const found = definition.steps.find((step) => step.stepIndex === stepIndex);
  if (found === undefined) throw new Error(`no step ${String(stepIndex)}`);
  return found;
}

function producerOrType(step: WorkflowStepRow): string {
  if (step.kind === 'activity') return step.activityType;
  return step.kind === 'gate_cycle' ? `${step.config.producerActivityType}?` : 'phases';
}

function succeeded(outputData: Record<string, unknown>): StepExecutionResult {
  return { status: 'success', activityRecordIds: [], outputData };
}

describe('the test determination step in the default table', () => {
  it('sits at 6, after the detailed design’s review: the planner moves to 7 and the rest to 8–13', () => {
    expect(definition.steps.map((step) => [step.stepIndex, producerOrType(step)])).toEqual([
      [1, 'design_triage'],
      [2, 'solution_architect'],
      [3, 'solution_architect?'],
      [4, 'detailed_design'],
      [5, 'detailed_design?'],
      [6, 'test_determination'],
      [7, 'release_planner'],
      [8, 'release_planner?'],
      [9, 'phases'],
      [10, 'developer?'],
      [11, 'preview_deploy'],
      [12, 'integration_review'],
      [13, 'cr_closer'],
    ]);
    expect(definition.steps.map((step) => step.id)).toEqual(
      definition.steps.map((step) => `default-cr-${String(step.stepIndex)}`),
    );
  });

  it('is the public default definition; one frozen before it keeps its own rows', () => {
    expect(buildDefaultDefinition('cr').steps).toEqual(definition.steps);
    expect(
      definitionsBeforeTestDetermination().cr.map((step) => producerOrType(step)),
    ).not.toContain('test_determination');
  });

  it('changes no other row: each keeps its config, one position later from the planner on', () => {
    const before = definitionsBeforeTestDetermination().cr;
    for (const old of before) {
      const moved = row(old.stepIndex < 6 ? old.stepIndex : old.stepIndex + 1);
      expect(moved.kind, String(old.stepIndex)).toBe(old.kind);
      const { stepSources, ...kept } = moved.config as typeof moved.config & {
        stepSources?: string[];
      };
      expect(kept, String(old.stepIndex)).toEqual(old.config);
      expect(stepSources, String(old.stepIndex)).toEqual(
        READS_THE_DECISION.has(moved.stepIndex) ? ['test_determination'] : undefined,
      );
    }
  });

  it('the developer’s phase rows read the decision too, and no other phase row', () => {
    const phase = buildDefinitionFrom('phase', PHASE_STEPS).steps;
    const before = definitionsBeforeTestDetermination().phase;
    expect(
      phase.flatMap((step) =>
        step.kind !== 'child_workflow' && step.config.stepSources !== undefined
          ? [step.stepIndex]
          : [],
      ),
    ).toEqual([1, 2]);
    for (const step of phase) {
      const old = legacyRow(before, step.stepIndex);
      const kept: Record<string, unknown> = { ...step.config };
      delete kept['stepSources'];
      expect(kept, String(step.stepIndex)).toEqual(old.config);
    }
  });

  it('enters as planning and is skipped at a minimal triage, as the detailed design is', () => {
    const step = row(6);
    const detail = legacyRow(definitionsBeforeTestDetermination().cr, 4);
    expect(step.config).toEqual({
      statusOnEntry: 'planning',
      skipAtDepth: { sourceStep: 1, depths: ['minimal'] },
      upstreamThroughLevel: 'detailed_design',
      selectsTests: true,
    });
    expect(skipSourceOf(step)).toBe(skipSourceOf(detail));
    expect(skippedAtDepth(step, 'minimal')).toBe(true);
    expect(skippedAtDepth(step, 'full')).toBe(false);
    expect(row(1)).toMatchObject({ kind: 'activity', activityType: 'design_triage' });
  });

  it('every step that reads the triage still names step 1', () => {
    for (const step of definition.steps) {
      const source = skipSourceOf(step);
      if (source !== null) expect(source, String(step.stepIndex)).toBe(1);
      if (step.kind === 'gate_cycle' && step.config.levelSource !== undefined) {
        expect(step.config.levelSource, String(step.stepIndex)).toBe(1);
      }
    }
    const planner = row(7);
    if (planner.kind !== 'activity') throw new Error('step 7 is not an activity');
    expect(parametersAtDepth(planner, () => ({ depth: 'minimal' }))).toEqual({
      detailedDesign: 'skipped',
    });
    expect(parametersAtDepth(planner, () => ({ depth: 'full' }))).toEqual({
      detailedDesign: true,
    });
  });

  it('the phases still read the planner’s output at full depth, not the test decision', () => {
    const results = new Map<number, StepExecutionResult>([
      [1, succeeded({ depth: 'full' })],
      [2, succeeded({ summary: 'design' })],
      [3, succeeded({ decision: 'approved' })],
      [4, succeeded({ summary: 'detail' })],
      [5, succeeded({ decision: 'approved' })],
      [6, succeeded({ summary: 'test decision' })],
      [7, succeeded({ summary: 'plan' })],
      [8, succeeded({ decision: 'approved' })],
    ]);
    expect(plannerOutput(results, definition.steps)).toEqual({ summary: 'plan' });
  });

  it('is a seed boundary of its own between the detailed design’s review and the planner', () => {
    expect(seedableBoundaries(definition.steps)).toEqual([
      { name: 'request_intake', stepIndex: 0 },
      { name: 'design_triage', stepIndex: 1 },
      { name: 'solution_architect', stepIndex: 2 },
      { name: 'design_review', stepIndex: 3 },
      { name: 'detailed_design', stepIndex: 4 },
      { name: 'detailed_design_review', stepIndex: 5 },
      { name: 'test_determination', stepIndex: 6 },
      { name: 'release_planner', stepIndex: 7 },
      { name: 'plan_review', stepIndex: 8 },
    ]);
  });

  it('is a redo target by its own key and name, and the planner’s target moves with it', () => {
    expect(crTarget(recorded, 6)).toMatchObject({
      scope: 'cr',
      stepIndex: 6,
      stepKey: 'default-cr-6--',
      label: 'Test Determination',
    });
    expect(crTarget(recorded, 7)).toMatchObject({ stepKey: 'default-cr-7--' });
    expect(stepLabel(row(7))).toBe(
      stepLabel(legacyRow(definitionsBeforeTestDetermination().cr, 6)),
    );
    expect(crTarget(recorded, 9).scope).toBe('implementation');
  });

  it('no gate can send a correction to the decision: it is no level’s upstream producer, only a person’s redo target', () => {
    for (const step of [...definition.steps, ...buildDefinitionFrom('phase', PHASE_STEPS).steps]) {
      if (step.kind === 'child_workflow') continue;
      expect(step.config.upstreamProducers ?? [], String(step.stepIndex)).not.toContain(
        'test_determination',
      );
      if (step.kind !== 'gate_cycle') continue;
      expect(step.config.producerActivityType).not.toBe('test_determination');
      expect(step.config.validatorActivityTypes).not.toContain('test_determination');
    }
    expect(crTarget(recorded, 6).scope).toBe('cr');
  });

  it('a stop after the detailed design stops before the test determination; the others stop where they did', () => {
    expect(stopsBefore('solution_architect')).toBe(4);
    expect(stopsBefore('detailed_design')).toBe(6);
    expect(stopsBefore('release_planner')).toBe(9);
  });
});
