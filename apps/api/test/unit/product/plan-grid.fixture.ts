/* eslint-disable security/detect-non-literal-fs-filename -- static fixture directory */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { PlanFitAnswer } from '@rogo/api-schemas';
import type { PlanRulesContext } from '../../../src/product/core/work/plan-grid-rules.js';

export const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, '../../fixtures/plan-grid', name), 'utf8');
export const PLAN = fixture('multi-area.md');
export const AREA = '5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6';
export const REPO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
export const OPEN = '0f0e0d0c-0b0a-4998-8776-655443322110';
export const CONTEXT: PlanRulesContext = {
  customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  clientId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  projectId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  repositoryId: REPO,
  productAreas: [{ id: AREA, title: 'Billing exports', parentId: null }],
  functionalAreaIds: ['invoicing', 'refunds', 'auth', 'reports'],
  openWorkItems: [{ id: OPEN, displayNumber: 'TD-7' }],
  existingWork: [],
  synchronization: {
    enforcedDepth: 1,
    repositoryIds: [REPO],
    mappings: [
      {
        customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        productId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        areaId: AREA,
        repositoryId: REPO,
        functionalAreaId: 'invoicing',
        revision: 'head-1',
      },
    ],
    repositoryMaps: [
      {
        repositoryId: REPO,
        name: 'ledgerly',
        map: {
          status: 'ok',
          headSha: 'head-1',
          messages: [],
          areas: [
            { id: 'invoicing', name: 'Billing exports', purpose: 'Export invoices.', parent: null },
            { id: 'refunds', name: 'Refunds', purpose: 'Refund money.', parent: null },
            { id: 'auth', name: 'Authentication', purpose: 'Sign in.', parent: null },
            { id: 'reports', name: 'Reports', purpose: 'Read reports.', parent: null },
          ],
        },
      },
    ],
  },
};
export function fitAnswer(): PlanFitAnswer {
  return {
    newAreas: [
      { area: 'A2', verdict: 'justified', reason: 'Refund audit is a distinct child concept.' },
    ],
    workItems: ['W1', 'W3', 'W2'].map((workItem) => ({
      workItem,
      verdict: 'right_size',
      reason: 'One cohesive deliverable in one pull request.',
    })),
  };
}
