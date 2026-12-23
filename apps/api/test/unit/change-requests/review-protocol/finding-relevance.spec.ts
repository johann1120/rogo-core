import { findingRelevanceSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type { ReviewProtocolGateContext } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { relevanceProblem } from '../../../../src/change-requests/core/review-protocol/finding-relevance.js';
import { findingClaimGateFindings } from '../../../../src/change-requests/core/structured-contract/finding-claim-rule.js';
import { listStructuredContracts } from '../../../../src/change-requests/core/structured-contract/index.js';

const obligationId = 'exceptions#1';
const context: ReviewProtocolGateContext = {
  submittedBy: 'agent',
  round: 1,
  run: { activityType: 'review', memberKey: null },
  findingProtocol: 2,
};
const proof = findingRelevanceSchema.parse({
  basis: 'regression',
  source: 'phase base: route.ts:8',
  path: 'create accepts empty ids',
  failure: 'normalize throws on empty id',
  impact: 'a supported request returns 500',
  evidence: ['route.ts:12', 'normalize.ts:5'],
});
const comparison = {
  before: 'handler rejected empty ids',
  after: 'handler passes empty ids through',
};
const defect = {
  id: 'f',
  blocking: true,
  text: proof.failure,
  anchor: 'normalize.ts:5',
  obligationId,
};
describe('blocking relevance is separate from truth', () => {
  it('applies the same supported-path test at every registered level', () => {
    registerActivityContracts();
    const reviewers = listStructuredContracts().filter(
      (c) => c.reviewProtocol?.side === 'reviewer' && c.reviewProtocol.findingTargets,
    );
    expect(reviewers).toHaveLength(4);
    for (const contract of reviewers) {
      const judge = (relevance?: unknown) => {
        const finding = {
          ...defect,
          kind: 'must_fix',
          severity: 'blocking',
          file: 'normalize.ts',
          line: 5,
          sectionId: 'design#1',
          phaseId: 'P1',
          comment: [proof.failure],
          category: 'tests',
          finding: [proof.failure],
          relevance,
        };
        return findingClaimGateFindings(
          contract,
          { comments: [finding], findings: [finding] },
          { reviewProtocol: context },
        );
      };
      expect(judge(), contract.id).toMatchObject([{ code: 'finding_relevance_missing' }]);
      expect(
        judge({ ...proof, phaseBase: { before: 'throws', after: 'throws' } }),
        contract.id,
      ).toHaveLength(1);
      expect(judge({ ...proof, phaseBase: comparison }), contract.id).toEqual([]);
      expect(
        judge({ ...proof, basis: 'requirement', source: 'R-5 empty ids must return 400' }),
        contract.id,
      ).toEqual([]);
      expect(judge({ ...proof, basis: 'obligation', source: 'foreign' }), contract.id).toHaveLength(
        1,
      );
      expect(judge({ ...proof, basis: 'obligation', source: obligationId }), contract.id).toEqual(
        [],
      );
    }
  });
  it('requires a reason for late discovery, a separate repair comparison, and new evidence for reopening', () => {
    const review = {
      ...context,
      round: 2,
      settledFindings: new Map([['prior', { obligationId, evidence: proof.evidence }]]),
    };
    const regression = { ...proof, phaseBase: comparison };
    expect(relevanceProblem({ ...defect, relevance: regression }, review)).toContain('previous');
    expect(
      relevanceProblem(
        { ...defect, relevance: { ...regression, missedOriginal: 'missed the second handler' } },
        review,
      ),
    ).toBeNull();
    const relevance = { ...regression, sinceReview: comparison };
    expect(relevanceProblem({ ...defect, relevance }, review)).toBeNull();
    expect(
      relevanceProblem({ ...defect, text: 'reworded', reopens: 'prior', relevance }, review),
    ).toContain('new evidence');
    expect(
      relevanceProblem(
        { ...defect, reopens: 'prior', relevance: { ...relevance, evidence: ['second.ts:8'] } },
        review,
      ),
    ).toBeNull();
    expect(relevanceProblem({ ...defect, blocking: false }, review)).toBeNull();
  });
});
