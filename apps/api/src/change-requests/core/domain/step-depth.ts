// What a step is at the triage's depth (design-levels-adoption 9.1, 9.2): whether its row says it is
// not run at that depth (`skipAtDepth`), and the parameters it is told there (`depthParameters`).
// The depth is the one the design triage hoisted onto its output (`depth`), read off the step the
// row names — the same reading as the superseded `depth_overrides`. Rows frozen before either field
// carry neither, and answer as they always did: run, told `parameters` alone.
//
// One reading for the workflow, which decides the skip, and for every reader that has to know the
// design a change request has (9.4): a `minimal` change request whose definition skips the detailed
// design has the high-level design as its design, as one frozen before the design split does.
//
// Pure: no command, safe in the workflow bundle.

import { projectStepOutput } from './step-output-projection.js';
import type { StepDepth, WorkflowStepRow } from './workflow.js';

/**
 * The triage depth an output hoists; null when it hoists none (or one no row is read against).
 * Read through the workflow's projection of the routing facts (`forWorkflow` first, a flat
 * record's top level after).
 */
export function stepDepthOf(
  output: Readonly<Record<string, unknown>> | null | undefined,
): StepDepth | null {
  const depth = projectStepOutput(output)?.depth;
  return depth === 'minimal' || depth === 'full' ? depth : null;
}

// A row's own config, whatever its kind; a child workflow's carries neither field.
function depthConfigOf(row: WorkflowStepRow): {
  skipAtDepth?: { sourceStep: number; depths: readonly StepDepth[] };
  depthParameters?: {
    sourceStep: number;
    minimal?: Record<string, unknown>;
    full?: Record<string, unknown>;
  };
} {
  if (row.kind === 'child_workflow') return {};
  return row.config;
}

/** The step index whose depth decides whether `row` runs; null when its row skips at no depth. */
export function skipSourceOf(row: WorkflowStepRow): number | null {
  return depthConfigOf(row).skipAtDepth?.sourceStep ?? null;
}

/** Whether `row` is not run at `depth`. A row that names no skip runs at every depth. */
export function skippedAtDepth(row: WorkflowStepRow, depth: StepDepth | null): boolean {
  const skip = depthConfigOf(row).skipAtDepth;
  return skip !== undefined && depth !== null && skip.depths.includes(depth);
}

/**
 * The parameters `row` is told: its own `parameters`, with what its row states for `depth` over
 * them. The depth is read off `output(sourceStep)`.
 */
export function parametersAtDepth(
  row: Extract<WorkflowStepRow, { kind: 'activity' }>,
  output: (stepIndex: number) => Readonly<Record<string, unknown>> | null | undefined,
): Record<string, unknown> {
  const own = { ...row.config.parameters };
  const told = row.config.depthParameters;
  if (told === undefined) return own;
  const atDepth = toldAt(told, stepDepthOf(output(told.sourceStep)));
  return atDepth === undefined ? own : { ...own, ...atDepth };
}

// Spelled out: a step-output-derived key has no business in an index expression.
function toldAt(
  told: { minimal?: Record<string, unknown>; full?: Record<string, unknown> },
  depth: StepDepth | null,
): Record<string, unknown> | undefined {
  if (depth === 'minimal') return told.minimal;
  if (depth === 'full') return told.full;
  return undefined;
}

/**
 * Whether a change request whose CR definition is `steps` and whose triage hoisted `depth` runs no
 * detailed design: a row of that activity type its definition skips at that depth. A definition
 * with no such row (frozen before the design split) is not this — it is `preDesignSplit`.
 */
export function skipsActivityAtDepth(
  steps: readonly WorkflowStepRow[],
  activityType: string,
  depth: StepDepth | null,
): boolean {
  return steps.some(
    (row) =>
      row.kind === 'activity' && row.activityType === activityType && skippedAtDepth(row, depth),
  );
}
