import {
  type FlowSeatsScope,
  flowSeatsFor,
} from '../../../agent-execution/core/assignments/flow-seats.js';
import type { LevelSeats } from '../doer-flows/shared/flow.js';
import type { WorkflowDefinitionRow } from '../domain/workflow.js';
import { declaredFlowOf, type FlowWiring, flowGateOf } from './gate-settings.js';

export async function flowWiringFor(
  definitions: readonly WorkflowDefinitionRow[],
  scope: FlowSeatsScope,
): Promise<FlowWiring> {
  const seats = new Map<string, LevelSeats[]>();
  for (const step of definitions.flatMap((definition) => definition.steps)) {
    if (step.kind !== 'gate_cycle' || step.config.levelId === undefined) continue;
    const name = declaredFlowOf(step.config.levelId);
    if (name === undefined || name === 'doer-reviewer') continue;
    seats.set(step.config.levelId, await flowSeatsFor(flowGateOf(step.config), scope));
  }
  return { seatsOf: (levelId) => seats.get(levelId) };
}
