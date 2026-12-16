// Which doer continues over a budget ceiling is its level's declaration, read off the frozen row it
// runs at (plan-review-on-the-shared-doer-reviewer-base 5.1, `continues_across_budget`), never its
// activity name: the state's refusal (`budgetContinuationRefusal`) and its invariant
// (`assertCrState`'s active executions) read it through `ownerContinuesAcrossBudget`, a row frozen
// before the field through the one legacy module. On today's tables the declaration equals the
// rule it replaced (`activityType === 'developer'`) at every row, for every level activity — so
// every recorded history gets the same answer.

import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { BudgetContinuationOwner } from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { assertCrState } from '../../../src/change-requests/core/state/assert.js';
import {
  budgetContinuationRefusal,
  frozenRowAt,
  ownerContinuesAcrossBudget,
} from '../../../src/change-requests/core/state/budget-continuation.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';

const TODAY: DefinitionSnapshot = {
  cr: buildDefaultDefinition('cr'),
  phase: buildDefaultDefinition('phase'),
};

// Every row's key, as the workflow builds it (`crStepKey`), a phase step's under one phase id.
function keyOf(kind: 'cr' | 'phase', row: WorkflowStepRow): string {
  return kind === 'cr' ? `cr/${row.id}` : `phase:p1/${row.id}`;
}

// A frozen definition whose one CR row is `row`, the phase template empty.
function frozenWith(row: WorkflowStepRow): DefinitionSnapshot {
  const table = (kind: 'cr' | 'phase', steps: WorkflowStepRow[]) => ({
    id: kind,
    name: kind,
    kind,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps,
  });
  return { cr: table('cr', [row]), phase: table('phase', []) };
}

function activityRow(activityType: string, continues?: boolean): WorkflowStepRow {
  return {
    id: 'work',
    stepIndex: 1,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: continues === undefined ? {} : { continuesAcrossBudget: continues },
  };
}

const owner: BudgetContinuationOwner = {
  workflowId: 'cr-cr',
  changeRequestId: 'cr',
  generation: 0,
  executionEpoch: 0,
  stepKey: 'cr/work',
  cycle: 1,
  activityType: 'developer',
  activityRecordId: 'rec-1',
  seat: { kind: 'single', key: 'main' },
};

// A state whose current step `cr/work` runs `who` as its eligible active execution.
function runningState(who: BudgetContinuationOwner): CrProgressState {
  const state = createCrState({ crId: who.changeRequestId });
  state.position = { ...state.position, crStepKey: who.stepKey, crStepIndex: 1, cycle: who.cycle };
  Reflect.set(state.steps, who.stepKey, {
    stepIndex: 1,
    kind: 'activity',
    statusOnEntry: 'implementation',
    activityType: who.activityType,
    status: 'running',
    cycle: who.cycle,
    recordIds: [who.activityRecordId],
    activeExecutions: { [who.activityRecordId]: { owner: who, eligible: true } },
  });
  return state;
}

describe('frozenRowAt', () => {
  it('finds a CR step by `cr/<id>` and a phase step by `phase:<phaseId>/<id>`', () => {
    const developerRow = TODAY.phase.steps.find(
      (row) => row.kind === 'activity' && row.activityType === 'developer',
    );
    expect(developerRow).toBeDefined();
    if (developerRow === undefined) return;
    expect(frozenRowAt(TODAY, `phase:any-phase/${developerRow.id}`)).toBe(developerRow);
    const first = TODAY.cr.steps[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(frozenRowAt(TODAY, `cr/${first.id}`)).toBe(first);
  });

  it('names no row for an unknown step or a key of another form', () => {
    expect(frozenRowAt(TODAY, 'cr/no-such-step')).toBeUndefined();
    expect(frozenRowAt(TODAY, 'phase:p1/no-such-step')).toBeUndefined();
    expect(frozenRowAt(TODAY, 'developer')).toBeUndefined();
  });
});

describe('ownerContinuesAcrossBudget', () => {
  it('reads what the frozen row declares, whatever the activity is named', () => {
    expect(ownerContinuesAcrossBudget(owner, frozenWith(activityRow('developer', false)))).toBe(
      false,
    );
    const other = { ...owner, activityType: 'another_doer' };
    expect(ownerContinuesAcrossBudget(other, frozenWith(activityRow('another_doer', true)))).toBe(
      true,
    );
  });

  it('reads the legacy answer — the developer — on a row frozen before the field, or none', () => {
    expect(ownerContinuesAcrossBudget(owner, frozenWith(activityRow('developer')))).toBe(true);
    const other = { ...owner, activityType: 'another_doer' };
    expect(ownerContinuesAcrossBudget(other, frozenWith(activityRow('another_doer')))).toBe(false);
    expect(ownerContinuesAcrossBudget(owner, null)).toBe(true);
    expect(ownerContinuesAcrossBudget(other, null)).toBe(false);
  });

  it("equals the developer rule it replaced at every row of today's tables, for every level activity", () => {
    const types = LEVELS.flatMap((level) => [level.doer, ...reviewersOf(level)]);
    const tables = [
      ['cr', TODAY.cr],
      ['phase', TODAY.phase],
    ] as const;
    for (const [kind, table] of tables) {
      for (const row of table.steps) {
        for (const activityType of types) {
          const at = { stepKey: keyOf(kind, row), activityType };
          expect(ownerContinuesAcrossBudget(at, TODAY), `${at.stepKey} ${activityType}`).toBe(
            activityType === 'developer',
          );
        }
      }
    }
  });
});

describe('budgetContinuationRefusal', () => {
  it('lets the eligible owner carry on where its row declares it continues', () => {
    const state = runningState(owner);
    expect(
      budgetContinuationRefusal(state, owner, frozenWith(activityRow('developer', true))),
    ).toBe(null);
    const other = { ...owner, activityType: 'another_doer' };
    expect(
      budgetContinuationRefusal(
        runningState(other),
        other,
        frozenWith(activityRow('another_doer', true)),
      ),
    ).toBe(null);
  });

  it('refuses an owner whose row declares it does not continue', () => {
    expect(
      budgetContinuationRefusal(
        runningState(owner),
        owner,
        frozenWith(activityRow('developer', false)),
      ),
    ).toBe('stale_record');
  });
});

describe("assertCrState's active executions", () => {
  it('holds an eligible execution to its row where the caller holds the frozen definition', () => {
    const other = { ...owner, activityType: 'another_doer' };
    const state = runningState(other);
    expect(() => {
      assertCrState(state, undefined, {
        definition: frozenWith(activityRow('another_doer', false)),
      });
    }).toThrow('continuation seat is not eligible');
    expect(() => {
      assertCrState(state, undefined, {
        definition: frozenWith(activityRow('another_doer', true)),
      });
    }).not.toThrow();
  });

  it('holds only the seat without the frozen definition', () => {
    const other = { ...owner, activityType: 'another_doer' };
    expect(() => {
      assertCrState(runningState(other));
    }).not.toThrow();
    const panel = { ...owner, seat: { kind: 'panel_member' as const, key: 'm1' } };
    expect(() => {
      assertCrState(runningState(panel));
    }).toThrow('continuation seat is not eligible');
  });
});
