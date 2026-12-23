// The registered checks of the doer/reviewer framework (design-levels-adoption 1.2, 1.3) — the
// registry file a check is added to: one entry per check, under its own id. A level names the ones
// its delivery is held to (`levels.ts`); a gate reads each through `checkOf`, so the doer's submit
// gate and whatever shows a reviewer the result run the one registered function.
//
// Not imported by the step tables (`levels.ts` is): a check reaches the review protocol, which
// reads the tables.

import { detailedDesignAreaPlacementCheck } from '../activities/detailed-design/checks/area-placement.js';
import { detailedDesignFunctionalAreaListCheck } from '../activities/detailed-design/checks/functional-area-list.js';
import { detailedDesignTestListCheck } from '../activities/detailed-design/checks/test-list.js';
import { plannerAreaPlacementCheck } from '../activities/release-plan/checks/area-placement.js';
import { plannerLocatorResolveCheck } from '../activities/release-plan/checks/locator-resolve.js';
import { architectAreaPlacementCheck } from '../activities/solution-design/checks/area-placement.js';
import { architectInterfacesCheck } from '../activities/solution-design/checks/interfaces.js';
import { designLocatorResolveCheck } from '../activities/solution-design/checks/locator-resolve.js';
import { architectRequirementCoverageCheck } from '../activities/solution-design/checks/requirement-coverage.js';
import { designRequirementVerificationCheck } from '../activities/solution-design/checks/requirement-verification.js';
import type { AnyCheck } from '../doer-reviewer/check.js';
import { claimsCheck } from '../structured-contract/checks/claims.js';
import { obligationLedgerCheck } from '../structured-contract/checks/obligation-ledger.js';
import { requirementSpecsCheck } from '../structured-contract/checks/requirement-specs.js';
import { traceCheck } from '../structured-contract/checks/trace.js';

export const CHECKS = {
  'obligation-ledger': obligationLedgerCheck,
  claims: claimsCheck,
  'design.locator-resolve': designLocatorResolveCheck,
  'design.requirement-verification': designRequirementVerificationCheck,
  // Advisory (design-levels-adoption 6.1): one check for every level with a parent.
  'design.trace': traceCheck,
  'architect.requirement-coverage': architectRequirementCoverageCheck,
  'architect.area-placement': architectAreaPlacementCheck,
  'architect.interfaces': architectInterfacesCheck,
  'detailed-design.area-placement': detailedDesignAreaPlacementCheck,
  'detailed-design.functional-area-list': detailedDesignFunctionalAreaListCheck,
  'detailed-design.test-list': detailedDesignTestListCheck,
  'planner.locator-resolve': plannerLocatorResolveCheck,
  'planner.area-placement': plannerAreaPlacementCheck,
  // Advisory at the developer's gate (design-levels-adoption 7.2, principle 9); its code review
  // refuses an approval on what it finds (C11), the effect the existence check it re-homes had.
  'code.requirement-specs': requirementSpecsCheck,
} as const satisfies Readonly<Record<string, AnyCheck>>;

export type CheckId = keyof typeof CHECKS;

// The checks the engine runs for every contract by its capabilities, not a level's gate:
// `judgeGate` appends the obligation ledger (`answersObligations` / `attestsObligations`) and the
// claims (the doer adapter's `claimsOf`) to every submission. A level declares them where its
// doer has the capability (`doer-reviewer-framework.spec.ts`); its gate's own steps never run
// them (`levelGateSteps`).
export const CHECKS_THE_ENGINE_RUNS: readonly CheckId[] = ['obligation-ledger', 'claims'];

/** The registered check by its id, typed as registered. */
export function checkOf<TId extends CheckId>(id: TId): (typeof CHECKS)[TId] {
  // eslint-disable-next-line security/detect-object-injection -- CheckId is a literal key of CHECKS
  return CHECKS[id];
}
