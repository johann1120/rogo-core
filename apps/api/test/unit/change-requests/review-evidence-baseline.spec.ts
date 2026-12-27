import { beforeAll, describe, expect, it } from 'vitest';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { reviewSession } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/session.js';
import {
  contractForRun,
  obligationGateFindings,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { developerContext } from '../../_helpers/developer-prompt-context.js';
import { obligation } from '../../_helpers/review-gate.js';
import { TestStepComments } from '../../_helpers/store-records.js';

beforeAll(() => {
  registerActivityContracts();
});

describe('first detailed design review without experiment evidence', () => {
  it.each(['doer-reviewer', 'doer-review-and-do'])('preserves the %s handoff', async (flow) => {
    const combined = flow === 'doer-review-and-do';
    const item = obligation('arch.storage', 1, 'must');
    const context = developerContext({
      activityType: 'detailed_design_review_l3',
      activityRole: 'reviewer',
      structuredContract: 'detailed_design_review@1',
      stepKey: 'review-1',
      stepParameters: { cycle: 1, revision: 1, assuranceLevel: 3, findingProtocol: 2 },
      ...(combined && { reviewAndDoProducer: 'detailed_design' }),
      priorOutputs: {
        detailed_design: {
          summary: ['Preserve stored items'],
          payload: { files: [{ path: 'store.ts', change: 'Reuse the writer' }] },
          obligationLedger: { digest: ledgerDigestOf([item]), obligations: [item] },
          documentConformance: [
            { documentId: item.documentId, status: 'holds', locator: 'store.ts' },
          ],
        },
      },
    });
    const resolve = (id: string) =>
      contractForRun(id, context.changeRequestId, () => Promise.resolve(null), {
        findingProtocol: 2,
      });
    const reviewer = await resolve('detailed_design_review@1');
    const contract = combined
      ? reviewSession(
          reviewer,
          await resolve('detailed_design@1'),
          new TestStepComments(createInMemoryStore()),
          {
            authorType: 'agent',
            authorId: 'reviewer',
            activityRecordId: context.activityRecordId,
            changeRequestId: context.changeRequestId,
          },
        ).contract
      : reviewer;
    expect(userMessageSections(context)).toMatchSnapshot();
    expect(contract.stepTools).toMatchSnapshot();
    expect(contract.attestsObligations).toBeDefined();
    const attestation = attestationContextFor(
      context.priorOutputs,
      null,
      (path) => path === 'store.ts',
    );
    const approval = (upstreamConformance: unknown[]) =>
      obligationGateFindings(
        contract,
        { verdict: 'approve', comments: [], conditions: [], upstreamConformance },
        { submittedBy: 'agent', attestation },
      ).map((finding) => finding.code);
    const confirmation = {
      documentId: item.documentId,
      obligationId: item.id,
      activityType: 'detailed_design',
      assessment: 'confirmed' as const,
      reason: 'The existing store writer preserves the item.',
      locator: 'store.ts',
    };
    expect(approval([])).toEqual(['attestation_missing']);
    expect(approval([confirmation])).toEqual([]);
    expect(approval([{ ...confirmation, assessment: 'disputed' }])).toEqual([
      'verdict_must_send_back',
    ]);
  });
});
