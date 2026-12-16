// The gate cycle a record ran in — its own module so both the gate helpers
// (`gateValidators.ts`) and the panel helpers (`panel.ts`) read it without importing each other.

import type { ActivityRecordRow } from './snapshotTypes';

/**
 * The gate cycle a record ran in (1-based) — the gate's budget counter, never the round: a redo
 * resets it, so two rounds of one step can share a gate cycle (_plans/activity-data-model.md, D3).
 *
 * Given the record's step (`runTree.ts`'s `WorkflowStepRecords`), a record the run tree placed
 * reads its round's stored `gateCycle`. Otherwise it is what the executor told it, merged into the
 * persisted `inputData.parameters` alongside `assuranceLevel` (`activity-executor.ts`'s
 * `stepParametersOf`) — never inferred from an attempt number, never defaulted. `null` for every
 * record outside a gate, which is most of them.
 */
export function cycleOf(
  record: Pick<ActivityRecordRow, 'inputData'> & { readonly id?: string },
  step?: {
    roundOf(
      recordId: string,
    ): { readonly id: string | null; readonly gateCycle: number | null } | undefined;
  },
): number | null {
  const round = step === undefined || record.id === undefined ? undefined : step.roundOf(record.id);
  if (round !== undefined && round.id !== null) return round.gateCycle;
  const parameters = record.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return null;
  }
  const cycle = (parameters as Record<string, unknown>)['cycle'];
  return typeof cycle === 'number' && Number.isInteger(cycle) && cycle >= 1 ? cycle : null;
}
