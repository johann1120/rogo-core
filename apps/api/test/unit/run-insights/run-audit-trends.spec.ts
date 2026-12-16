import { runAuditInputSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { checkWaivers } from '../../../src/run-insights/core/run-audit/checks/check-waivers.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { attemptOf, viewOf } from '../../fixtures/run-records/views.js';

describe('customer-scoped cross-CR refusal, park and cost counts', () => {
  it('counts the saved waived outcome through the delivery reader', () => {
    const result = checkWaivers.run(
      viewOf({
        attempts: [
          attemptOf({
            activityType: 'developer',
            outputData: {
              shape: 'structured',
              contractId: 'developer@1',
              identity: { side: 'doer', recordId: 'r', levelId: 'developer', cycle: 1 },
              payload: {},
              delivered: { documents: [] },
              checks: [
                {
                  checkId: 'claims',
                  describe: 'Claims',
                  mode: 'blocking',
                  codes: ['claim_refuted'],
                  findings: [{ code: 'claim_refuted' }],
                  items: [{ kind: 'part', id: 'claim1', outcome: 'waived' }],
                  waiver: {
                    id: 'w',
                    checkId: 'claims',
                    evidenceId: 'e',
                    by: 'Ada',
                    reason: 'Accepted once.',
                    grantedAt: '2026-11-11T12:00:00.000Z',
                    consumedAt: null,
                  },
                },
              ],
            },
          }),
        ],
      }),
    );
    expect(result.metrics).toEqual({ waived: 1 });
    expect(result.rows).toContainEqual({
      scope: 'step',
      key: 'developer',
      metric: 'checks_waived',
      value: 1,
    });
  });
  it('keeps actual counts, scopes customers and bounds each table', async () => {
    const store = new InMemoryRunAuditStore();
    store.trendRows.set('customer-a', {
      source: 'sealed_audited_runs',
      refusals: [
        {
          checkId: 'obligation-ledger',
          code: 'doc_unknown_id',
          activityType: 'developer',
          refusals: 3,
          changeRequests: 2,
        },
        {
          checkId: 'claims',
          code: 'claim_refuted',
          activityType: 'solution_architect',
          refusals: 1,
          changeRequests: 1,
        },
      ],
      parks: [{ kind: 'error', cause: 'gate_defect', parks: 2, changeRequests: 2 }],
      costs: [
        {
          activityType: 'developer',
          costUsd: 12.5,
          chargedUsd: 0,
          estimatedUsd: 12.5,
          changeRequests: 2,
        },
      ],
    });
    expect((await store.trends('customer-a', 1)).refusals).toEqual([
      {
        checkId: 'obligation-ledger',
        code: 'doc_unknown_id',
        activityType: 'developer',
        refusals: 3,
        changeRequests: 2,
      },
    ]);
    expect((await store.trends('customer-b', 20)).refusals).toEqual([]);
  });
  it('the run_audit tool takes a CR or the caller’s customer scope', () => {
    expect(runAuditInputSchema.safeParse({ across: 'customer', limit: 20 }).success).toBe(true);
    expect(runAuditInputSchema.safeParse({}).success).toBe(false);
    expect(runAuditInputSchema.safeParse({ across: 'all_customers' }).success).toBe(false);
  });
});
