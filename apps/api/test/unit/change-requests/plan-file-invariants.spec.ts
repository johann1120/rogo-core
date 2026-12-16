// Structural invariant 3 for `plan.yaml` (`plan-phases-and-steps.md`): no Prisma model, column or
// query for the plan. A property of the SOURCE, not of any one call. Invariant 1 — only the files
// that own the plan file name it — is the lint rule `rogo/plan-file-named-by-its-owners`
// (eslint-rules/plan-file-named-by-its-owners.js, its allow-list in eslint.config.js): it read every
// production file here, and ESLint reads them anyway. This one reads `schema.prisma`, which ESLint
// does not lint.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../../..');

describe('plan.yaml invariants', () => {
  it('adds no Prisma model, column or query for the plan (invariant 3)', () => {
    const schema = readFileSync(path.join(repoRoot, 'apps/api/prisma/schema.prisma'), 'utf8');
    // `EpicPlan` is not this plan. It is an Epic's plan — which change
    // requests make the Epic, and in which waves they run — kept by the work
    // items feature (_plans/initiatives-and-epics/detailed-design-stage2.md,
    // chunk 4d). A CR's implementation plan still lives only in plan.yaml.
    // `ProductPlanCheck` and `ProductPlanFiling` are not this plan either: a plan file written in
    // Rogo's work units, checked and filed as features and work items by product
    // (_plans/plans-in-rogo-work-units.md, Phases 4 and 5), before any change request exists.
    const OTHER_PLANS = new Set(['EpicPlan', 'ProductPlanCheck', 'ProductPlanFiling']);
    const planModels = [...schema.matchAll(/^model\s+(\S*[Pp]lan\S*)\s*\{/gm)]
      .map((m) => m[1])
      .filter((name) => name !== undefined && !OTHER_PLANS.has(name));
    expect(planModels).toEqual([]);
  });
});
