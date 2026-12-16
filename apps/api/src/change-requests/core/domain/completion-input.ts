// Frozen data capability: which accepted work a run consumes. No activity-name policy.
import type { CompletionDeclaration, UpstreamRef } from '@rogo/api-schemas';

export interface CompletionInput {
  readonly level: string;
  readonly aggregate: boolean;
  readonly consumers?: readonly string[] | undefined;
}

/** Accepted phase records are separate from the current producer and from a CR-scope fix. */
export interface PhaseDeliveryReferences {
  readonly level: string;
  readonly references: readonly UpstreamRef[];
}

/** Workflow-owned facts persisted with an attempt, including explicit first-generation zero. */
export interface CompletionExecutionFacts {
  readonly aggregateLevel?: string;
  readonly phaseDeliveries?: PhaseDeliveryReferences;
  readonly completionInput?: CompletionInput;
  readonly completionPolicy?: CompletionDeclaration;
  readonly completionGeneration?: number;
}

export function completionExecutionFieldsOf(
  input: {
    readonly [K in keyof CompletionExecutionFacts]?: CompletionExecutionFacts[K] | undefined;
  },
): CompletionExecutionFacts {
  return {
    ...(input.aggregateLevel === undefined ? {} : { aggregateLevel: input.aggregateLevel }),
    ...(input.phaseDeliveries === undefined ? {} : { phaseDeliveries: input.phaseDeliveries }),
    ...(input.completionInput === undefined ? {} : { completionInput: input.completionInput }),
    ...(input.completionPolicy === undefined ? {} : { completionPolicy: input.completionPolicy }),
    ...(input.completionGeneration === undefined
      ? {}
      : { completionGeneration: input.completionGeneration }),
  };
}

/** Runtime views use the canonical generation name; persisted dispatch keeps its explicit key. */
export function completionRunContextFieldsOf(
  input: CompletionExecutionFacts,
): Omit<CompletionExecutionFacts, 'completionGeneration'> & { generation?: number } {
  const { completionGeneration, ...fields } = completionExecutionFieldsOf(input);
  return {
    ...fields,
    ...(completionGeneration === undefined ? {} : { generation: completionGeneration }),
  };
}
