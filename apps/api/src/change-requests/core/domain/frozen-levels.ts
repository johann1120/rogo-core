// The doer/reviewer levels a FROZEN definition declares (plan-review-on-the-shared-doer-reviewer-base
// 3.1): each level gate row carries its level's id and parents (`levelId`, `levelParent`,
// `levelParentWhenSkipped`, written by `doer-reviewer/gate-rows.ts` when the step tables are built),
// so a started change request knows its levels from the rows it froze — never from a declaration,
// which the workflow may not read (depcruise `workflows-never-read-a-level-declaration`).
//
// Read by the workflow (`infrastructure/temporal/workflows/upstream.ts`, the ancestors' accepted
// record ids handed to every level activity) and by the design correction's evidence read
// (`review-protocol/design-correction-evidence-read.ts`, a level id back to its opening). Pure, no
// zod: it rides in the workflow bundle.

import type { WorkflowStepRow } from './workflow.js';

type GateRow = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
type ActivityRow = Extract<WorkflowStepRow, { kind: 'activity' }>;

/** One level as a frozen definition declares it on its gate row. */
export interface FrozenLevel {
  readonly id: string;
  // The level's doer: the gate's producer.
  readonly producer: string;
  readonly parent: string | null;
  readonly parentWhenSkipped?: string;
  // The definition the level's gate is in: the CR's or the phase template's.
  readonly scope: 'cr' | 'phase';
  readonly gate: GateRow;
  // The row that delivers the level's work before its gate; undefined when the definition has none.
  readonly opening: ActivityRow | undefined;
}

export interface FrozenDefinitions {
  readonly cr: readonly WorkflowStepRow[];
  readonly phase: readonly WorkflowStepRow[];
}

/**
 * Every level the frozen rows declare, by id — the CR's first, then the phase template's (a level
 * declared in both is the CR's). Null when no row declares one: a definition frozen before the rows
 * carried their level, which stays on the legacy upstream path.
 */
export function frozenLevelsOf(
  definitions: FrozenDefinitions,
): ReadonlyMap<string, FrozenLevel> | null {
  const levels = new Map<string, FrozenLevel>();
  for (const [scope, rows] of [
    ['cr', definitions.cr],
    ['phase', definitions.phase],
  ] as const) {
    for (const row of rows) {
      if (row.kind !== 'gate_cycle') continue;
      const id = row.config.levelId;
      if (id === undefined || levels.has(id)) continue;
      const parentWhenSkipped = row.config.levelParentWhenSkipped;
      levels.set(id, {
        id,
        producer: row.config.producerActivityType,
        parent: row.config.levelParent ?? null,
        ...(parentWhenSkipped !== undefined && { parentWhenSkipped }),
        scope,
        gate: row,
        opening: openingOf(rows, row),
      });
    }
  }
  return levels.size === 0 ? null : levels;
}

/** The level whose doer is `activityType`, or undefined. */
export function frozenLevelOfDoer(
  levels: ReadonlyMap<string, FrozenLevel>,
  activityType: string,
): FrozenLevel | undefined {
  return [...levels.values()].find((level) => level.producer === activityType);
}

// The gate's opening: the nearest activity row of its producer before it, as the plan review's
// exact delivery owner finds it (`review-protocol/exact-design-delivery.ts`).
function openingOf(rows: readonly WorkflowStepRow[], gate: GateRow): ActivityRow | undefined {
  let found: ActivityRow | undefined;
  for (const row of rows) {
    if (
      row.kind === 'activity' &&
      row.activityType === gate.config.producerActivityType &&
      row.stepIndex < gate.stepIndex &&
      (found === undefined || row.stepIndex > found.stepIndex)
    )
      found = row;
  }
  return found;
}
