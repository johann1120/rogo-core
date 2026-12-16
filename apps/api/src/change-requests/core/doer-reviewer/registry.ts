// The level and check registry (design-levels-adoption 1.1, 1.2): the declared levels and the
// registered checks, read by id. Built once from the registry files (`core/levels/levels.ts`,
// `core/levels/checks.ts`) — adding a level or a check is one entry there, and nothing here
// changes (principle 6, O).
//
// Built fail-loud: a declaration that names a level or a check nobody declared, a reviewer two
// levels claim, or a parent chain that loops is a wiring bug, refused when the registry is built
// rather than met by a run.
//
// Pure: no I/O, no clock.

import type { AnyCheck } from './check.js';
import type { LevelDefinition } from './level.js';
import { reviewersOf } from './level.js';

export interface LevelRegistry<TChecks extends Readonly<Record<string, AnyCheck>>> {
  readonly levels: readonly LevelDefinition[];
  readonly checks: TChecks;
  // The level by its id; throws on an id no level declares.
  level(id: string): LevelDefinition;
  // The level whose doer is this activity type; undefined: none.
  levelOfDoer(activityType: string): LevelDefinition | undefined;
  // The level one of whose reviewers is this activity type; undefined: none.
  levelOfReviewer(activityType: string): LevelDefinition | undefined;
  // The check by its id, as registered.
  check<TId extends keyof TChecks & string>(id: TId): TChecks[TId];
  // The checks a level declares, in its order.
  checksOf(levelId: string): AnyCheck[];
  // The level's parent; null for a top level.
  parentOf(levelId: string): LevelDefinition | null;
  // The level its delivery traces to on a run: its parent when that ran, else the one it declares
  // for a skipped parent (`parentWhenSkipped`), else still its parent.
  effectiveParentOf(levelId: string, parentRan: boolean): LevelDefinition | null;
}

/** The registry over `levels` and `checks`, every cross-reference resolved — or the wiring error. */
export function createLevelRegistry<TChecks extends Readonly<Record<string, AnyCheck>>>(
  levels: readonly LevelDefinition[],
  checks: TChecks,
): LevelRegistry<TChecks> {
  const errors = registryErrors(levels, checks);
  if (errors.length > 0) {
    throw new Error(`The level registry does not hold together: ${errors.join('; ')}`);
  }
  const byId = new Map(levels.map((level) => [level.id, level]));
  const checkMap = new Map<string, AnyCheck>(Object.entries(checks));
  const level = (id: string): LevelDefinition => {
    const found = byId.get(id);
    if (found === undefined) throw new Error(`No level "${id}" is declared`);
    return found;
  };
  return {
    levels,
    checks,
    level,
    levelOfDoer: (activityType) => levels.find((entry) => entry.doer === activityType),
    levelOfReviewer: (activityType) =>
      levels.find((entry) => reviewersOf(entry).includes(activityType)),
    // eslint-disable-next-line security/detect-object-injection -- `id` is a literal key of the registered checks, typed by them
    check: (id) => checks[id],
    checksOf: (levelId) =>
      level(levelId).checks.flatMap((id) => {
        const check = checkMap.get(id);
        return check === undefined ? [] : [check];
      }),
    parentOf: (levelId) => {
      const parent = level(levelId).parent;
      return parent === null ? null : level(parent);
    },
    effectiveParentOf: (levelId, parentRan) => {
      const declared = level(levelId);
      const id = parentRan ? declared.parent : (declared.parentWhenSkipped ?? declared.parent);
      return id === null ? null : level(id);
    },
  };
}

// A level's fallback for a skipped parent (`parentWhenSkipped`) that no level declares.
function skippedParentErrors(
  levels: readonly LevelDefinition[],
  ids: ReadonlySet<string>,
): string[] {
  return levels.flatMap((level) =>
    level.parentWhenSkipped === undefined || ids.has(level.parentWhenSkipped)
      ? []
      : [
          `level "${level.id}" names "${level.parentWhenSkipped}" for a skipped parent, which is not declared`,
        ],
  );
}

/** Every way `levels` and `checks` fail to hold together; `[]` when they do. */
export function registryErrors(
  levels: readonly LevelDefinition[],
  checks: Readonly<Record<string, AnyCheck>>,
): string[] {
  const ids = new Set(levels.map((level) => level.id));
  const checkIds = new Set(Object.keys(checks));
  const errors: string[] = [
    ...duplicates(levels.map((level) => level.id)).map((id) => `level "${id}" is declared twice`),
    ...duplicates(levels.map((level) => level.doer)).map(
      (doer) => `"${doer}" is the doer of two levels`,
    ),
    ...duplicates(levels.flatMap((level) => reviewersOf(level))).map(
      (reviewer) => `"${reviewer}" reviews at two levels`,
    ),
    ...Object.entries(checks)
      .filter(([key, check]) => key !== check.id)
      .map(([key, check]) => `check "${check.id}" is registered under "${key}"`),
    ...skippedParentErrors(levels, ids),
  ];
  for (const level of levels) {
    if (level.parent !== null && !ids.has(level.parent)) {
      errors.push(`level "${level.id}" names parent "${level.parent}", which is not declared`);
    }
    if (level.noteDownTo !== null && !ids.has(level.noteDownTo)) {
      errors.push(`level "${level.id}" notes down to "${level.noteDownTo}", which is not declared`);
    }
    for (const id of level.checks) {
      if (!checkIds.has(id)) {
        errors.push(`level "${level.id}" names check "${id}", which is not registered`);
      }
    }
    if (parentLoops(level, levels)) errors.push(`level "${level.id}"'s parents loop`);
  }
  return errors;
}

function duplicates(values: readonly string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}

function parentLoops(start: LevelDefinition, levels: readonly LevelDefinition[]): boolean {
  const seen = new Set<string>([start.id]);
  let parent = start.parent;
  while (parent !== null) {
    if (seen.has(parent)) return true;
    seen.add(parent);
    const id = parent;
    parent = levels.find((level) => level.id === id)?.parent ?? null;
  }
  return false;
}
