// `PANEL_CAPABLE_ACTIVITIES` is a literal — the workflow imports it, and the
// contracts import zod, which a Temporal workflow cannot bundle
// (_plans/review-panels.md 1.2). This pins the literal, both ways, to the
// contracts: a type is panel-capable exactly when the structured contract
// that serves it (its `activityType` or one of its `alsoServes`) declares a
// consolidate mode. The two designs do (`_plans/mvp-rework/09-design-panel.md`): the high-level
// design (`solution_architect`) and the detailed design. The four review contracts dropped theirs,
// since a review runs one reviewer (obligation-list-review-and-scoped-revision 5.2).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  isPanelCapable,
  PANEL_CAPABLE_ACTIVITIES,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  listStructuredContracts,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/registry.js';

// Every activity type a contract serves, mapped to that contract.
function typesByContract(contracts: StructuredContract[]): Map<string, StructuredContract> {
  const out = new Map<string, StructuredContract>();
  for (const contract of contracts) {
    for (const activityType of [contract.activityType, ...(contract.alsoServes ?? [])]) {
      out.set(activityType, contract);
    }
  }
  return out;
}

function declaresConsolidate(contract: StructuredContract): boolean {
  return contract.consolidate !== undefined;
}

describe('PANEL_CAPABLE_ACTIVITIES — pinned to the contracts that declare consolidate', () => {
  let served: Map<string, StructuredContract>;

  beforeAll(() => {
    resetStructuredContracts();
    registerActivityContracts();
    served = typesByContract(listStructuredContracts());
  });

  afterAll(() => {
    resetStructuredContracts();
  });

  it('names only types whose contract declares a consolidate mode', () => {
    const wrong = [...PANEL_CAPABLE_ACTIVITIES].filter((activityType) => {
      const contract = served.get(activityType);
      return contract === undefined || !declaresConsolidate(contract);
    });
    expect(wrong, 'in the set, but no contract serving it declares consolidate').toEqual([]);
  });

  it('names every type whose contract declares a consolidate mode', () => {
    const missing = [...served]
      .filter(([, contract]) => declaresConsolidate(contract))
      .map(([activityType]) => activityType)
      .filter((activityType) => !PANEL_CAPABLE_ACTIVITIES.has(activityType));
    expect(missing, 'its contract declares consolidate, but it is not in the set').toEqual([]);
  });

  it('is the two designs and the test determination: no other contract declares a consolidate mode, a review least of all', () => {
    expect([...PANEL_CAPABLE_ACTIVITIES].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'detailed_design',
      'solution_architect',
      'test_determination',
    ]);
    expect(
      [...served.values()]
        .filter((contract) => declaresConsolidate(contract))
        .map((contract) => contract.id)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['detailed_design@1', 'solution_design@1', 'test_determination@1']);
    for (const review of [
      'design_review_l2',
      'detailed_design_review_l2',
      'plan_review_l1',
      'code_review_l3',
      'cr_reviewer',
    ]) {
      expect(isPanelCapable(review), review).toBe(false);
    }
  });

  it('a design or test determination consolidator owes every item and revises alone', () => {
    for (const activityType of ['solution_architect', 'detailed_design', 'test_determination']) {
      const mode = served.get(activityType)?.consolidate;
      expect(mode?.owes, activityType).toBe('every');
      expect(mode?.reviseBy, activityType).toBe('consolidator');
      expect(mode !== undefined && 'attestationsOf' in mode, activityType).toBe(false);
    }
  });

  it('isPanelCapable answers from the set', () => {
    for (const activityType of served.keys()) {
      expect(isPanelCapable(activityType), activityType).toBe(
        PANEL_CAPABLE_ACTIVITIES.has(activityType),
      );
    }
    // A prose activity has no contract, so no consolidate mode.
    expect(isPanelCapable('integration_review')).toBe(false);
    expect(isPanelCapable('made_up_type')).toBe(false);
  });
});
