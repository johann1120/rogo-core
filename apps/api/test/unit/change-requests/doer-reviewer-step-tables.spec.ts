// The step tables built from the level declarations (design-levels-adoption 1.1): the rows are
// byte for byte the rows the tables held before the levels existed, each design and plan gate's
// producer and reviewers are its level's, and a change request frozen before Phase 1 runs the rows
// it was started with — a declaration edited later reaches the next change request only.
//
// The before-Phase-1 tables and definitions are a fixture captured from the code as it stood
// (`test/fixtures/doer-reviewer/before-phase-1.json`). Phase 9 changed three rows on purpose — the
// detailed design and its review skip at a `minimal` triage, the planner is told so — and nothing
// else: the comparison applies exactly that change to the capture (`withPhase9`). The merge gate's
// validators and label changed on purpose too (`withChecksOnlyMergeGate`). Test-determination 3.3
// put the test decision at step 6, moved every later CR row down by one and named it as a step
// source on five rows (`withTestDetermination`), applied last so the earlier changes keep the
// capture's own indexes.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { gateRowConfigOf } from '../../../src/change-requests/core/doer-reviewer/gate-rows.js';
import type { LevelDefinition } from '../../../src/change-requests/core/doer-reviewer/level.js';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { parseStepTable } from '../../../src/change-requests/core/pipeline/parse-step.js';
import {
  CR_STEPS,
  PHASE_STEPS,
  type StepTableRow,
} from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  gateNaming,
  validatorsFor,
} from '../../../src/change-requests/core/review-protocol/roster.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BEFORE = JSON.parse(
  readFileSync(path.join(HERE, '../../fixtures/doer-reviewer/before-phase-1.json'), 'utf8'),
) as {
  stepTables: { cr: StepTableRow[]; phase: StepTableRow[] };
  definition: RecordedDefinition;
};

// Design-levels-adoption 9.1/9.2, and nothing else: rows 4 and 5 gain their skip at `minimal`, row 6
// the parameters it is told there — each key appended where the table writes it.
const SKIP = { source_step: 1, depths: ['minimal'] };
const TOLD = { source_step: 1, minimal: { detailedDesign: 'skipped' } };
const SKIP_PARSED = { sourceStep: 1, depths: ['minimal'] };
const TOLD_PARSED = { sourceStep: 1, minimal: { detailedDesign: 'skipped' } };

function withPhase9<T extends { stepIndex: number; config?: unknown }>(
  rows: readonly T[],
  skip: unknown,
  told: unknown,
  keys: { skip: string; told: string },
): T[] {
  return rows.map((row) => {
    const config = row.config as Record<string, unknown>;
    if (row.stepIndex === 4 || row.stepIndex === 5) {
      return { ...row, config: { ...config, [keys.skip]: skip } };
    }
    if (row.stepIndex === 6) return { ...row, config: { ...config, [keys.told]: told } };
    return row;
  });
}

// Designed-tests-decide-merge-gate-runs-check 2.3, and nothing else: the merge gate (step 9) runs
// `local_verification` alone, under its new label.
function withChecksOnlyMergeGate<T extends { stepIndex: number; config?: unknown }>(
  rows: readonly T[],
  validatorsKey: string,
): T[] {
  return rows.map((row) =>
    row.stepIndex === 9
      ? {
          ...row,
          config: {
            ...(row.config as Record<string, unknown>),
            [validatorsKey]: ['local_verification'],
            label: 'Final check (merge gate)',
          },
        }
      : row,
  );
}

// Plan-review-on-the-shared-doer-reviewer-base 3.1 and 5.2, and nothing else: each level gate row
// gains its level's id and parents (`gateRowConfigOf`), after its reviewers — the CR's design,
// detailed design and plan gates (steps 3, 5, 7) and the phase's code review (phase step 2) — and
// every row that dispatches a level gains the level's declaration fields (5.2): the gates after
// their parents, the doers' activity rows (steps 2, 4, 6 and phase step 1) and the hand-built final
// review (step 9) at their end.
interface LevelFields {
  id: string;
  parent: string | null;
  parentWhenSkipped?: string;
}
const CR_LEVEL_FIELDS = new Map<number, LevelFields>([
  [3, { id: 'architect', parent: null }],
  [5, { id: 'detailed_design', parent: 'architect' }],
  [7, { id: 'planner', parent: 'detailed_design', parentWhenSkipped: 'architect' }],
]);
const PHASE_LEVEL_FIELDS = new Map<number, LevelFields>([
  [2, { id: 'developer', parent: 'planner' }],
]);

// The declaration fields of each level's rows (5.2): its upstream's doers, root first, and its flags.
interface RowFields {
  upstream: string[];
  routes: boolean;
  continues: boolean;
}
const ARCHITECT_ROWS: RowFields = { upstream: [], routes: false, continues: false };
const DETAIL_ROWS: RowFields = {
  upstream: ['solution_architect'],
  routes: false,
  continues: false,
};
const PLANNER_ROWS: RowFields = {
  upstream: ['solution_architect', 'detailed_design'],
  routes: true,
  continues: false,
};
const DEVELOPER_ROWS: RowFields = {
  upstream: ['solution_architect', 'detailed_design', 'release_planner'],
  routes: false,
  continues: true,
};
const CR_ROW_FIELDS = new Map<number, RowFields>([
  [2, ARCHITECT_ROWS],
  [3, ARCHITECT_ROWS],
  [4, DETAIL_ROWS],
  [5, DETAIL_ROWS],
  [6, PLANNER_ROWS],
  [7, PLANNER_ROWS],
  [9, DEVELOPER_ROWS],
]);
const PHASE_ROW_FIELDS = new Map<number, RowFields>([
  [1, DEVELOPER_ROWS],
  [2, DEVELOPER_ROWS],
]);

function rowFieldsOf(fields: RowFields, form: 'raw' | 'parsed'): [string, unknown][] {
  return form === 'raw'
    ? [
        ['upstream_producers', fields.upstream],
        ['routes_design_corrections', fields.routes],
        ['continues_across_budget', fields.continues],
      ]
    : [
        ['upstreamProducers', fields.upstream],
        ['routesDesignCorrections', fields.routes],
        ['continuesAcrossBudget', fields.continues],
      ];
}

function levelFieldsOf(level: LevelFields, form: 'raw' | 'parsed'): [string, unknown][] {
  const skipped = level.parentWhenSkipped;
  return form === 'raw'
    ? [
        ['level_id', level.id],
        ['level_parent', level.parent],
        ...(skipped === undefined
          ? []
          : [['level_parent_when_skipped', skipped] as [string, unknown]]),
      ]
    : [
        ['levelId', level.id],
        ['levelParent', level.parent],
        ...(skipped === undefined
          ? []
          : [['levelParentWhenSkipped', skipped] as [string, unknown]]),
      ];
}

function withLevelFields<T extends { stepIndex: number; config?: unknown }>(
  rows: readonly T[],
  table: 'cr' | 'phase',
  form: 'raw' | 'parsed',
): T[] {
  return rows.map((row) => {
    const level = (table === 'cr' ? CR_LEVEL_FIELDS : PHASE_LEVEL_FIELDS).get(row.stepIndex);
    const declared = (table === 'cr' ? CR_ROW_FIELDS : PHASE_ROW_FIELDS).get(row.stepIndex);
    if (declared === undefined) return row;
    const added = rowFieldsOf(declared, form);
    const entries = Object.entries((row.config ?? {}) as Record<string, unknown>);
    if (level === undefined) return { ...row, config: Object.fromEntries([...entries, ...added]) };
    const after = form === 'raw' ? 'validators_by_level' : 'validatorsByLevel';
    const config = Object.fromEntries(
      entries.flatMap(([key, value]): [string, unknown][] =>
        key === after ? [[key, value], ...levelFieldsOf(level, form), ...added] : [[key, value]],
      ),
    );
    return { ...row, config };
  });
}

const TEST_DETERMINATION_INDEX = 6;
const CR_STEP_SOURCE_ROWS = [7, 8, 10];
const PHASE_STEP_SOURCE_ROWS = [1, 2];
const TEST_DETERMINATION_ROW = {
  raw: {
    stepIndex: TEST_DETERMINATION_INDEX,
    kind: 'activity',
    activityType: 'test_determination',
    config: {
      status_on_entry: 'planning',
      skip_at_depth: SKIP,
      upstream_through_level: 'detailed_design',
      selects_tests: true,
    },
  },
  parsed: {
    id: `default-cr-${String(TEST_DETERMINATION_INDEX)}`,
    stepIndex: TEST_DETERMINATION_INDEX,
    kind: 'activity',
    activityType: 'test_determination',
    config: {
      statusOnEntry: 'planning',
      skipAtDepth: SKIP_PARSED,
      upstreamThroughLevel: 'detailed_design',
      selectsTests: true,
    },
    nextStepIndex: null,
  },
};

function frozenIndexOf(table: 'cr' | 'phase', stepIndex: number): number {
  return table === 'cr' && stepIndex > TEST_DETERMINATION_INDEX ? stepIndex - 1 : stepIndex;
}

function withTestDetermination<T extends { stepIndex: number; config?: unknown }>(
  rows: readonly T[],
  table: 'cr' | 'phase',
  form: 'raw' | 'parsed',
): T[] {
  const key = form === 'raw' ? 'step_sources' : 'stepSources';
  const sourced = table === 'cr' ? CR_STEP_SOURCE_ROWS : PHASE_STEP_SOURCE_ROWS;
  const moved = rows.map((row) => {
    if (table !== 'cr' || row.stepIndex < TEST_DETERMINATION_INDEX) return row;
    const stepIndex = row.stepIndex + 1;
    return 'id' in row
      ? { ...row, id: `default-cr-${String(stepIndex)}`, stepIndex }
      : { ...row, stepIndex };
  });
  const placed =
    table === 'cr'
      ? [
          ...moved.filter((row) => row.stepIndex < TEST_DETERMINATION_INDEX),
          (form === 'raw'
            ? TEST_DETERMINATION_ROW.raw
            : TEST_DETERMINATION_ROW.parsed) as unknown as T,
          ...moved.filter((row) => row.stepIndex > TEST_DETERMINATION_INDEX),
        ]
      : moved;
  return placed.map((row) =>
    sourced.includes(row.stepIndex)
      ? {
          ...row,
          config: { ...(row.config as Record<string, unknown>), [key]: ['test_determination'] },
        }
      : row,
  );
}

const RAW_KEYS = { skip: 'skip_at_depth', told: 'depth_parameters' };
const PARSED_KEYS = { skip: 'skipAtDepth', told: 'depthParameters' };

// Completion-policy Phase 1 adds only this declaration to new definitions. Removing that one
// field recreates the historical tables/definitions; the historical capture is never rewritten.
function withoutCompletionPolicy<T extends { config?: unknown }>(
  rows: readonly T[],
  raw = false,
): T[] {
  return rows.map((row) => {
    if (row.config === undefined) return row;
    const config = Object.fromEntries(
      Object.entries(row.config as Record<string, unknown>).filter(
        ([key]) =>
          ![
            'completion_policy',
            'completionPolicy',
            'completion_input',
            'completionInput',
          ].includes(key),
      ),
    );
    if (raw && Object.keys(config).length === 0) {
      const before = { ...row };
      delete before.config;
      return before;
    }
    return {
      ...row,
      config,
    };
  });
}

function gateRow(stepIndex: number): Extract<StepTableRow, { kind: 'gate_cycle' }> {
  const row = CR_STEPS.find((entry) => entry.stepIndex === stepIndex);
  if (row?.kind !== 'gate_cycle') throw new Error(`step ${String(stepIndex)} is not a gate`);
  return row;
}

describe('step tables built from the level declarations', () => {
  it('are byte for byte the tables before the levels existed', () => {
    expect(JSON.stringify(withoutCompletionPolicy(CR_STEPS, true))).toBe(
      JSON.stringify(
        withTestDetermination(
          withLevelFields(
            withChecksOnlyMergeGate(
              withPhase9(BEFORE.stepTables.cr, SKIP, TOLD, RAW_KEYS),
              'validator_activity_types',
            ),
            'cr',
            'raw',
          ),
          'cr',
          'raw',
        ),
      ),
    );
    expect(JSON.stringify(withoutCompletionPolicy(PHASE_STEPS, true))).toBe(
      JSON.stringify(
        withTestDetermination(
          withLevelFields(BEFORE.stepTables.phase, 'phase', 'raw'),
          'phase',
          'raw',
        ),
      ),
    );
  });

  it('build the default definitions the before-Phase-1 snapshot recorded, hash and all', () => {
    const current = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
    const snapshot = {
      cr: { ...current.cr, steps: withoutCompletionPolicy(current.cr.steps) },
      phase: { ...current.phase, steps: withoutCompletionPolicy(current.phase.steps) },
    };
    const expected = {
      cr: {
        ...BEFORE.definition.cr,
        steps: withTestDetermination(
          withLevelFields(
            withChecksOnlyMergeGate(
              withPhase9(BEFORE.definition.cr.steps, SKIP_PARSED, TOLD_PARSED, PARSED_KEYS),
              'validatorActivityTypes',
            ),
            'cr',
            'parsed',
          ),
          'cr',
          'parsed',
        ),
      },
      phase: {
        ...BEFORE.definition.phase,
        steps: withTestDetermination(
          withLevelFields(BEFORE.definition.phase.steps, 'phase', 'parsed'),
          'phase',
          'parsed',
        ),
      },
    };
    expect(snapshot).toEqual(expected);
    expect(hashDefinitions(snapshot)).toBe(hashDefinitions(expected));
    expect(hashDefinitions(current)).not.toBe(hashDefinitions(snapshot));
    // The capture's own hash still names the capture: the definition before Phase 9.
    expect(hashDefinitions({ cr: BEFORE.definition.cr, phase: BEFORE.definition.phase })).toBe(
      BEFORE.definition.hash,
    );
  });

  it.each([
    [3, 'architect'],
    [5, 'detailed_design'],
    [8, 'planner'],
  ] as const)('gate %i names its level (%s) as producer and reviewers', (stepIndex, levelId) => {
    const level = LEVEL_REGISTRY.level(levelId);
    const row = gateRow(stepIndex);
    expect(row.config.producer_activity_type).toBe(level.doer);
    expect(row.config.validators_by_level).toEqual({
      '1': level.reviewers[1],
      '2': level.reviewers[2],
      '3': level.reviewers[3],
    });
    // The doer's own row, just before its gate, is the level's doer too.
    const doerRow = CR_STEPS.find((entry) => entry.stepIndex === stepIndex - 1);
    expect(doerRow?.activityType).toBe(level.doer);
  });

  it.each([
    ['cr', 3, 'architect'],
    ['cr', 5, 'detailed_design'],
    ['cr', 8, 'planner'],
    ['phase', 2, 'developer'],
  ] as const)('%s gate %i carries its level (%s): its id and parents, from the declaration (3.1)', (table, stepIndex, levelId) => {
    const level = LEVEL_REGISTRY.level(levelId);
    const row = (table === 'cr' ? CR_STEPS : PHASE_STEPS).find(
      (entry) => entry.stepIndex === stepIndex,
    );
    if (row?.kind !== 'gate_cycle')
      throw new Error(`${table} step ${String(stepIndex)} is no gate`);
    expect(row.config.level_id).toBe(level.id);
    expect(row.config.level_parent).toBe(level.parent);
    expect(row.config.level_parent_when_skipped).toBe(level.parentWhenSkipped);
    // A definition frozen before carries none of them: it stays on the legacy upstream path.
    const frozen = (table === 'cr' ? BEFORE.definition.cr : BEFORE.definition.phase).steps.find(
      (entry) => entry.stepIndex === frozenIndexOf(table, stepIndex),
    );
    if (frozen?.kind !== 'gate_cycle') throw new Error('the frozen row is no gate');
    expect(frozen.config.levelId).toBeUndefined();
  });

  it.each([
    ['cr', 2, 'architect'],
    ['cr', 3, 'architect'],
    ['cr', 4, 'detailed_design'],
    ['cr', 5, 'detailed_design'],
    ['cr', 7, 'planner'],
    ['cr', 8, 'planner'],
    ['cr', 10, 'developer'],
    ['phase', 1, 'developer'],
    ['phase', 2, 'developer'],
  ] as const)('%s row %i dispatches its level (%s) and carries its declaration (5.2)', (table, stepIndex, levelId) => {
    const level = LEVEL_REGISTRY.level(levelId);
    const row = (table === 'cr' ? CR_STEPS : PHASE_STEPS).find(
      (entry) => entry.stepIndex === stepIndex,
    );
    const config = row?.config as Record<string, unknown> | undefined;
    const ancestors: string[] = [];
    for (let parent = LEVEL_REGISTRY.parentOf(levelId); parent !== null; ) {
      ancestors.unshift(parent.doer);
      parent = LEVEL_REGISTRY.parentOf(parent.id);
    }
    expect(config?.['upstream_producers']).toEqual(ancestors);
    expect(config?.['routes_design_corrections']).toBe(level.routesDesignCorrections === true);
    expect(config?.['continues_across_budget']).toBe(level.continuesAcrossBudget === true);
    expect(config?.['completion_policy']).toEqual(level.completion);
    const parsed = parseStepTable(
      table === 'cr' ? CR_STEPS : PHASE_STEPS,
      (index) => `default-${table}-${String(index)}`,
    ).find((entry) => entry.stepIndex === stepIndex);
    expect(parsed?.config).toHaveProperty('completionPolicy', level.completion);
    // A definition frozen before carries none of them: it reads through the legacy module.
    const frozen = (table === 'cr' ? BEFORE.definition.cr : BEFORE.definition.phase).steps.find(
      (entry) => entry.stepIndex === frozenIndexOf(table, stepIndex),
    );
    expect(frozen?.config).not.toHaveProperty('upstreamProducers');
    expect(frozen?.config).not.toHaveProperty('completionPolicy');
  });

  it.each([
    4, 5,
  ])('phase system row %i freezes accepted developer inputs while historical rows remain unchanged', (stepIndex) => {
    const row = buildDefaultDefinition('phase').steps.find(
      (entry) => entry.stepIndex === stepIndex,
    );
    expect(row?.config).toMatchObject({
      completionInput: { level: 'developer', aggregate: false },
      completionPolicy: LEVEL_REGISTRY.level('developer').completion,
    });
    const old = BEFORE.definition.phase.steps.find((entry) => entry.stepIndex === stepIndex);
    expect(old?.config).not.toHaveProperty('completionInput');
    expect(old?.config).not.toHaveProperty('completionPolicy');
  });

  it("the phase's code review gate names the developer's level, local verification beside each reviewer (7.1)", () => {
    const level = LEVEL_REGISTRY.level('developer');
    const row = PHASE_STEPS.find((entry) => entry.stepIndex === 2);
    if (row?.kind !== 'gate_cycle') throw new Error('phase step 2 is not a gate');
    expect(row.config.producer_activity_type).toBe(level.doer);
    expect(row.config.validators_by_level).toEqual({
      '1': [...level.reviewers[1], 'local_verification'],
      '2': [...level.reviewers[2], 'local_verification'],
      '3': [...level.reviewers[3], 'local_verification'],
    });
    expect(PHASE_STEPS.find((entry) => entry.stepIndex === 1)?.activityType).toBe(level.doer);
  });

  it('keeps the placement keys after the producer and the reviewers, in the table’s order', () => {
    const level = LEVEL_REGISTRY.level('planner');
    const built = gateRowConfigOf(level, LEVEL_REGISTRY.levels, {
      status_on_entry: 'plan_review',
      level_source: 1,
      on_exhausted: 'block',
    });
    expect(Object.keys(built)).toEqual([
      'status_on_entry',
      'producer_activity_type',
      'validators_by_level',
      'level_id',
      'level_parent',
      'level_parent_when_skipped',
      'completion_policy',
      'upstream_producers',
      'routes_design_corrections',
      'continues_across_budget',
      'level_source',
      'on_exhausted',
    ]);
  });
});

describe('a change request frozen before Phase 1', () => {
  // A declaration edited after the CR started: its L2 reviewer renamed.
  const edited: LevelDefinition = {
    ...LEVEL_REGISTRY.level('architect'),
    reviewers: { 1: ['design_review_l1'], 2: ['design_review_l2_next'], 3: ['design_review_l3'] },
  };
  const tableNow = CR_STEPS.map((row) =>
    row.stepIndex === 3 && row.kind === 'gate_cycle'
      ? {
          ...row,
          config: gateRowConfigOf(edited, LEVEL_REGISTRY.levels, {
            status_on_entry: row.config.status_on_entry,
            level_source: row.config.level_source,
            max_cycles: row.config.max_cycles,
            cycle_budget: row.config.cycle_budget,
            on_block: row.config.on_block,
            on_exhausted: row.config.on_exhausted,
            label: row.config.label,
            discountable: row.config.discountable,
          }),
        }
      : row,
  );

  it('carries the rows it was started with, not what the declaration says now', () => {
    const frozen = BEFORE.definition;
    const nowRows = parseStepTable(tableNow, (index) => `default-cr-${String(index)}`);
    const nowGate = nowRows.find((row) => row.stepIndex === 3);
    const frozenGate = frozen.cr.steps.find((row) => row.stepIndex === 3);
    if (nowGate?.kind !== 'gate_cycle' || frozenGate?.kind !== 'gate_cycle') {
      throw new Error('step 3 is a gate');
    }
    expect(validatorsFor(nowGate.config, 2)).toEqual(['design_review_l2_next']);
    // What the frozen CR's gate runs at L2 is what it froze.
    expect(validatorsFor(frozenGate.config, 2)).toEqual(['design_review_l2']);
    // The roster reads the run's frozen definition, never a declaration: the old reviewer still
    // finds its gate there, and the renamed one finds none.
    const definition = { cr: frozen.cr, phase: frozen.phase };
    expect(gateNaming('design_review_l2', definition)?.producerActivityType).toBe(
      'solution_architect',
    );
    expect(gateNaming('design_review_l2_next', definition)).toBeNull();
  });

  it('still matches the hash its row recorded, so a redo does not refuse it as drifted', () => {
    const { hash, ...snapshot } = BEFORE.definition;
    expect(hashDefinitions(snapshot)).toBe(hash);
  });
});
