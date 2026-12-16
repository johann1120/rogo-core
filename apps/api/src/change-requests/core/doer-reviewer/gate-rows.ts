// A level's rows, built from its declaration (design-levels-adoption 1.1): the gate row's producer
// and reviewers per assurance level come from the `LevelDefinition`, everything else the row says —
// when it is entered, its budget, what blocking does, its label — from the table that places it.
// Built when the table is built (`pipeline/step-tables.ts`), never when a workflow runs: a started
// change request runs the row its frozen definition holds.
//
// The row is the snake_case shape the gate's zod schema parses, with its keys in the order every
// gate row of the tables has always written them (`status_on_entry`, then the producer, then the
// reviewers, then the rest). Phase 3 of plan-review-on-the-shared-doer-reviewer-base added the
// level's id and parents after the reviewers; Phase 5 the declaration's fields every row that
// dispatches the level carries (`levelRowFieldsOf`) after them — each a new definition hash, so
// only a change request started after it runs the rows with them; one frozen before keeps the rows
// it froze, read through `pipeline/legacy-row-declarations.ts`.

import type { z } from 'zod';

import type {
  activityStepConfigSchema,
  gateCycleStepConfigSchema,
} from '../domain/workflow-config-schemas.js';
import type { LevelDefinition } from './level.js';

export type GateRowConfig = z.input<typeof gateCycleStepConfigSchema>;
export type ActivityRowConfig = z.input<typeof activityStepConfigSchema>;

/**
 * What every row that dispatches a level carries of its declaration (5.2): the doers of its
 * upstream, and its two flags. Absent on a row frozen before them.
 */
export interface LevelRowFields {
  completion_policy?: import('./completion-sources.js').CompletionDeclaration;
  // The doers of every level this one builds on — its `parent` chain and each `parentWhenSkipped`
  // — root first. A run reads only those that ran; the row names them all.
  upstream_producers: string[];
  routes_design_corrections: boolean;
  continues_across_budget: boolean;
}

type LevelRowKey = keyof LevelRowFields;

/** What the table says of a level's gate row: everything but its producer and its reviewers. */
export type GateRowPlacement = Omit<
  GateRowConfig,
  | 'producer_activity_type'
  | 'validators_by_level'
  | 'validator_activity_types'
  | 'level_id'
  | 'level_parent'
  | 'level_parent_when_skipped'
  | LevelRowKey
>;

/**
 * The gate row config of `level`'s review, placed as `placement` says. `levels` are the declared
 * levels its upstream is read from. `alongside` names the validators the table runs beside the
 * level's reviewers at every assurance level, after them — a system check, no reviewer of the level
 * (`local_verification` at code review).
 */
export function gateRowConfigOf(
  level: LevelDefinition,
  levels: readonly LevelDefinition[],
  placement: GateRowPlacement,
  alongside: readonly string[] = [],
): GateRowConfig {
  const { status_on_entry: statusOnEntry, ...rest } = placement;
  return {
    ...(statusOnEntry !== undefined && { status_on_entry: statusOnEntry }),
    producer_activity_type: level.doer,
    validators_by_level: {
      '1': [...level.reviewers[1], ...alongside],
      '2': [...level.reviewers[2], ...alongside],
      '3': [...level.reviewers[3], ...alongside],
    },
    // The level's own declaration fields (plan-review-on-the-shared-doer-reviewer-base 3.1,
    // brought forward from Phase 5): the workflow may not read a declaration, so the frozen row
    // carries what it needs to hand each level its ancestors' accepted deliveries by id.
    level_id: level.id,
    level_parent: level.parent,
    ...(level.parentWhenSkipped !== undefined && {
      level_parent_when_skipped: level.parentWhenSkipped,
    }),
    ...levelRowFieldsOf(level, levels),
    ...(alongside.length > 0 && {
      completion_input: { level: level.id, aggregate: false, consumers: [...alongside] },
    }),
    ...rest,
  };
}

/** The activity row config of a row that runs `level`'s doer: `config`, then the level's fields. */
export function activityRowConfigOf(
  level: LevelDefinition,
  levels: readonly LevelDefinition[],
  config: Omit<ActivityRowConfig, LevelRowKey> = {},
): ActivityRowConfig {
  return { ...config, ...levelRowFieldsOf(level, levels) };
}

/** The declaration fields a row dispatching `level` carries, read from `levels` (5.2). */
export function levelRowFieldsOf(
  level: LevelDefinition,
  levels: readonly LevelDefinition[],
): LevelRowFields {
  return {
    ...(level.completion !== undefined && { completion_policy: level.completion }),
    upstream_producers: upstreamProducersOf(level, levels),
    routes_design_corrections: level.routesDesignCorrections === true,
    continues_across_budget: level.continuesAcrossBudget === true,
  };
}

/**
 * The doers of every level `level` builds on, root first: each parent's own upstream before it,
 * over both its `parent` and its `parentWhenSkipped` (5.1 — every ancestor that may run; a run reads
 * the ones that did). Throws on a parent `levels` does not declare: a wiring bug.
 */
export function upstreamProducersOf(
  level: LevelDefinition,
  levels: readonly LevelDefinition[],
): string[] {
  const out: string[] = [];
  const visit = (current: LevelDefinition, path: ReadonlySet<string>): void => {
    for (const id of [current.parent, current.parentWhenSkipped]) {
      if (id === null || id === undefined || path.has(id)) continue;
      const parent = levels.find((entry) => entry.id === id);
      if (parent === undefined) throw new Error(`No level "${id}" is declared`);
      visit(parent, new Set([...path, id]));
      if (!out.includes(parent.doer)) out.push(parent.doer);
    }
  };
  visit(level, new Set([level.id]));
  return out;
}
