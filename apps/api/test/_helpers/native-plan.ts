/* eslint-disable security/detect-non-literal-fs-filename -- the plan fixture is repository-owned */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PlanFitAnswer } from '@rogo/api-schemas';
import { TEST_IDS, type TestHarness } from '../integration/_setup.js';
export const PLAN_EXISTING_AREA = '5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6';
export const NATIVE_PLAN = readFileSync(
  path.join(import.meta.dirname, '../fixtures/plan-grid/multi-area.md'),
  'utf8',
);
export function cleanPlanFit(): PlanFitAnswer {
  return {
    newAreas: [{ area: 'A2', verdict: 'justified', reason: 'Refund audit has its own context.' }],
    workItems: ['W1', 'W3', 'W2'].map((workItem) => ({
      workItem,
      verdict: 'right_size',
      reason: 'One PR.',
    })),
  };
}
export async function nativePlanFixture(h: TestHarness, by = 'ada@example.com') {
  const read = {
    status: 'ok' as const,
    headSha: 'a'.repeat(40),
    messages: [],
    areas: [
      {
        id: 'invoicing',
        name: 'Billing exports',
        purpose: 'Invoices and their exports.',
        parent: null,
      },
      { id: 'refunds', name: 'Refunds', purpose: 'Money back.', parent: null },
    ],
  };
  h.store.branchFiles.set(
    `${TEST_IDS.repositoryId}:develop`,
    new Map([
      [
        '_rogo/functional-area-list.yaml',
        'functionalAreas:\n  - { id: invoicing, name: Billing exports, purpose: Invoices and their exports. }\n  - { id: refunds, name: Refunds, purpose: Money back. }\n',
      ],
      ['_rogo/policy.yaml', 'functionalAreas: [invoicing]\n'],
    ]),
  );
  h.product.mapOverrides.set(TEST_IDS.repositoryId, read);
  const scope = { customerId: TEST_IDS.customerId, productId: TEST_IDS.productId, by };
  await h.product.mappings.selectRepositories({
    ...scope,
    opId: 'plan-repositories',
    repositoryIds: [TEST_IDS.repositoryId],
  });
  const billing = await h.product.areas.create({
    ...scope,
    opId: 'plan-billing',
    title: 'Billing exports',
  });
  await h.product.mappings.record({
    ...scope,
    opId: 'plan-billing-mapping',
    areaId: billing.id,
    repositoryId: TEST_IDS.repositoryId,
    functionalAreaId: 'invoicing',
    revision: read.headSha,
  });
  const text = NATIVE_PLAN.replaceAll(PLAN_EXISTING_AREA, billing.id)
    .replace(
      'Rogo: ledgerly · Ledgerly · ledgerly-web · local',
      'Rogo: Test Repository · Test Product · Test Project · local',
    )
    .replace('TD-7 — the old formatter is retired there first', '');
  return { billing: billing.id, text };
}
