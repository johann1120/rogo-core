// A review runs one reviewer and takes no panel (_plans/obligation-list-review-and-scoped-revision.md,
// 1.4 and 5.2), keyed on its contract's reviewer capabilities; the review contracts dropped their
// consolidate mode, so no type is panel-capable (`PANEL_CAPABLE_ACTIVITIES` is empty) and the
// panel machinery stays, dormant, for a panel that is not a review (_plans/design-panel.md). So
// the machinery's own pins — saving a panel, resolving one — run the review types as the panel
// types they were: every registered contract again, a reviewer's without `attestsObligations` and
// its reviewer `reviewProtocol` and with a stand-in consolidate mode, and the review types back in
// the panel-capable set for the test that calls it. Call it after the harness registered the
// contracts (`buildTestApp`), in a test or a `beforeEach`.

import { onTestFinished } from 'vitest';

import { PANEL_CAPABLE_ACTIVITIES } from '../../src/change-requests/core/domain/activity-panel.js';
import type { StructuredContract } from '../../src/change-requests/core/structured-contract/contract.js';
import type { ConsolidateMode } from '../../src/change-requests/core/structured-contract/panel/consolidate-mode.js';
import {
  listStructuredContracts,
  registerStructuredContract,
  resetStructuredContracts,
} from '../../src/change-requests/core/structured-contract/registry.js';

// The types the retired `activity-panel` marker held: the ten review types.
export const RETIRED_REVIEW_PANEL_TYPES: readonly string[] = [
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
];

// What a review contract's consolidate mode was to the machinery: the panel revises (`panel`);
// the members' items and rendering are no part of what these pins hold.
const STAND_IN_MODE: ConsolidateMode = {
  itemsOf: () => [],
  attestationsOf: () => [],
  renderMembers: (members) => members.map((member) => `### ${member.key}`).join('\n\n'),
  reviseBy: 'panel',
  owes: 'blockers',
  leadBlock: 'panel-consolidate.md',
};

export function registerReviewsAsNonReviews(): void {
  const contracts = listStructuredContracts();
  resetStructuredContracts();
  for (const contract of contracts) {
    const reviewer =
      contract.attestsObligations !== undefined || contract.reviewProtocol?.side === 'reviewer';
    if (!reviewer) {
      registerStructuredContract(contract);
      continue;
    }
    const nonReview: StructuredContract = { ...contract, consolidate: STAND_IN_MODE };
    delete nonReview.attestsObligations;
    delete nonReview.reviewProtocol;
    registerStructuredContract(nonReview);
  }
  const live = PANEL_CAPABLE_ACTIVITIES as Set<string>;
  const added = RETIRED_REVIEW_PANEL_TYPES.filter((type) => !live.has(type));
  for (const type of added) live.add(type);
  onTestFinished(() => {
    for (const type of added) live.delete(type);
  });
}
