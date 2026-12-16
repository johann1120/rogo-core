// What each design step ran on (post-deploy-bench 0.4): every distinct resolved execution — agent,
// harness, model, effort — the CR's delivered design records name (`inputData.execution`), so a
// report says which models it measured, not only which agents were asked for. `executionMeasurer`
// makes the same family over another suite's steps (the planning suite's adds the planner's).

import type { StepExecution } from '../framework/domain.js';
import type { Measurer } from '../framework/ports.js';
import { isDelivered } from '../framework/records.js';
import { isDesignActivity } from './design-steps.js';

function keyOf(step: StepExecution): string {
  return [step.activityType, step.agentId, step.harness, step.model, step.effort].join('\u001F');
}

/** Every distinct execution of the delivered records whose activity `counts`. */
export function executionMeasurer(
  id: string,
  counts: (activity: string) => boolean,
): Measurer<{ steps: StepExecution[] }> {
  return {
    id,
    fields: ['steps'],
    measure({ records }) {
      const seen = new Map<string, StepExecution>();
      for (const record of records) {
        const execution = record.execution;
        if (execution === undefined || execution === null) continue;
        if (!counts(record.activityType) || !isDelivered(record)) continue;
        const step: StepExecution = { activityType: record.activityType, ...execution };
        if (!seen.has(keyOf(step))) seen.set(keyOf(step), step);
      }
      return {
        steps: [...seen.values()].toSorted((a, b) => a.activityType.localeCompare(b.activityType)),
      };
    },
  };
}

export const designExecutionMeasurer = executionMeasurer('design.execution', isDesignActivity);
