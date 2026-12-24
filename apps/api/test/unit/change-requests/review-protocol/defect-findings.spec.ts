import {
  failedEntrySchema,
  renderCodeReviewSummary,
  storedCodeReviewSchema,
  submitCodeReviewGateSchema,
} from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { PARK_CATALOG } from '../../../../src/change-requests/core/next-actions/park.js';
import type { ReviewProtocolGateContext } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { concernKeyOfEntry } from '../../../../src/change-requests/core/review-protocol/concern-key.js';
import {
  type FailedEntry,
  failedEntryIds,
  renderFailedList,
  reviewerFailedEntries,
} from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { outstandingFindings } from '../../../../src/change-requests/core/review-protocol/finding-decisions.js';
import {
  FindingHandoffError,
  findingOrigin,
} from '../../../../src/change-requests/core/review-protocol/finding-projection.js';
import { relevanceProblem } from '../../../../src/change-requests/core/review-protocol/finding-relevance.js';
import { responseFindings } from '../../../../src/change-requests/core/review-protocol/finding-response-rule.js';
import { contestedFindings } from '../../../../src/change-requests/core/review-protocol/finding-routing.js';
import {
  listStructuredContracts,
  resetStructuredContracts,
} from '../../../../src/change-requests/core/structured-contract/index.js';

const REVIEWER = 'code_review_l2';
const PRODUCER = 'developer';
const REVIEW_RECORD = 'record-review-1';
const DELIVERY = 'record-developer-1';
const FILE = 'src/route.ts';

function defect(id: string, line: number, basis: 'requirement' | 'regression') {
  return {
    id,
    blocking: true,
    text: `Defect ${id} at line ${String(line)}.`,
    anchor: `${FILE}:${String(line)}`,
    toHold: `Line ${String(line)} refuses the empty id.`,
    target: FILE,
    relevance: { basis },
  };
}

function projected(findings: readonly ReturnType<typeof defect>[]): FailedEntry[] {
  return reviewerFailedEntries({
    findingReviewId: REVIEW_RECORD,
    defectProducer: PRODUCER,
    reviewer: REVIEWER,
    attestations: [],
    findings,
    producers: [{ producer: PRODUCER, digest: 'sha256:list', obligationIds: ['req.ids#1'] }],
    deliveryRecordIds: { [PRODUCER]: DELIVERY },
  });
}

function stored(entries: readonly FailedEntry[]): FailedEntry[] {
  return failedEntrySchema.array().parse(structuredClone(entries));
}

const D1 = findingOrigin(REVIEW_RECORD, 'd1').id;
const D2 = findingOrigin(REVIEW_RECORD, 'd2').id;

describe('two independent defects on one file', () => {
  const entries = projected([defect('d1', 5, 'regression'), defect('d2', 9, 'requirement')]);

  it('are two failed entries of the developer, each with its own identity and basis', () => {
    expect(entries).toEqual([
      {
        source: 'reviewer',
        reviewer: REVIEWER,
        producer: PRODUCER,
        obligationId: null,
        ledgerDigest: null,
        deliveryRecordId: DELIVERY,
        reason: 'Defect d1 at line 5.',
        problem: 'Defect d1 at line 5.',
        anchor: `${FILE}:5`,
        findingId: 'd1',
        origin: findingOrigin(REVIEW_RECORD, 'd1'),
        toHold: 'Line 5 refuses the empty id.',
        basis: 'regression',
        target: FILE,
      },
      expect.objectContaining({
        obligationId: null,
        findingId: 'd2',
        basis: 'requirement',
        origin: findingOrigin(REVIEW_RECORD, 'd2'),
      }),
    ]);
  });

  it('read back unchanged after storage, with separate ids and concern keys', () => {
    const read = stored(entries);
    expect(read).toEqual(entries);
    expect(failedEntryIds(read)).toEqual([D1, D2]);
    expect(read.map((entry) => concernKeyOfEntry(entry))).toEqual([D1, D2]);
  });

  it('are shown to the developer as defects in the change, never as an obligation', () => {
    const text = renderFailedList(stored(entries));
    expect(text).toContain('## Failed list (answer every finding)');
    expect(text).toContain('a defect in this change');
    expect(text).toContain('Line 5 refuses the empty id.');
    expect(text).toContain('Line 9 refuses the empty id.');
    expect(text).not.toContain('null');
  });

  it('each owe the developer an answer, and one answer does not cover the other', () => {
    const revise = {
      baseRecordId: DELIVERY,
      baseDigest: 'sha256:base',
      basePayload: {},
      failedList: stored(entries),
    };
    const responseBase = { recordId: DELIVERY, digest: 'sha256:base' };
    const fixed = { id: D1, status: 'fixed', proof: 'route.spec.ts covers it', parts: [FILE] };
    const disputed = { id: D2, status: 'disputed', proof: 'R-5 allows it', parts: [] };
    const tree = { read: true };
    expect(
      responseFindings(revise, { responseBase, responses: [fixed] }, [FILE], [], tree),
    ).toEqual([{ code: 'invalid_finding_response', reason: `Missing responses for: ${D2}.` }]);
    expect(
      responseFindings(revise, { responseBase, responses: [fixed, disputed] }, [FILE], [], tree),
    ).toEqual([]);
  });

  it('close separately: the one the reviewer closes leaves, the other stays open', () => {
    const prior = stored(entries);
    const rows = [
      { id: D1, status: 'closed' as const, evidence: [`${FILE}:5`] },
      { id: D2, status: 'not_closed' as const, evidence: [], note: 'Line 9 still passes it.' },
    ];
    const open = outstandingFindings(prior, [], [{ reviewer: REVIEWER, rows }]);
    expect(open.map((entry) => (entry.source === 'reviewer' ? entry.findingId : null))).toEqual([
      'd2',
    ]);
  });

  it('a maintained dispute goes to a person with no obligation to name', () => {
    const prior = stored(entries);
    const responses = [{ id: D2, status: 'disputed' as const, proof: 'R-5 allows it', parts: [] }];
    const rows = [
      { id: D2, status: 'not_closed' as const, evidence: [], note: 'R-5 does not cover it.' },
    ];
    const [issue] = contestedFindings(prior, responses, [{ reviewer: REVIEWER, rows }], 'd2-rec');
    expect(issue).toMatchObject({ findingId: D2, obligationId: null, status: 'disputed' });
    const meaning = PARK_CATALOG['decide_finding']?.meaning({
      park: { finding: issue },
    } as never);
    expect(meaning).toContain('Defect in this change: Defect d2 at line 9.');
  });
});

describe('what a defect needs to reach the developer', () => {
  it('an acceptance condition and its own basis', () => {
    const noCondition = { ...defect('d1', 5, 'regression'), toHold: ' ' };
    expect(() => projected([noCondition])).toThrow(FindingHandoffError);
    const noBasis = { ...defect('d1', 5, 'regression'), relevance: { basis: 'obligation' } };
    expect(() => projected([noBasis as never])).toThrow(/requirement or regression basis/);
  });

  it('a reviewer whose contract takes no defects still needs an obligation', () => {
    expect(() =>
      reviewerFailedEntries({
        findingReviewId: REVIEW_RECORD,
        reviewer: 'design_review',
        attestations: [],
        findings: [defect('d1', 5, 'regression')],
        producers: [{ producer: 'detailed_design', digest: null, obligationIds: [] }],
      }),
    ).toThrow('Finding d1 needs an obligation and an acceptance condition.');
  });
});

describe('which reviewers take a defect with no obligation', () => {
  beforeAll(() => {
    resetStructuredContracts();
    registerActivityContracts();
  });

  it('the code review, charged to the developer, and no other reviewer', () => {
    const taking = listStructuredContracts()
      .filter((contract) => contract.attestsObligations?.verdictPolicy.defects !== undefined)
      .map((contract) => [contract.id, contract.attestsObligations?.verdictPolicy.defects]);
    expect(taking).toEqual([['code_review@1', { producer: 'developer' }]]);
  });
});

describe('a defect across rounds', () => {
  const context: ReviewProtocolGateContext = {
    submittedBy: 'agent',
    round: 2,
    run: { activityType: REVIEWER, memberKey: null },
    findingProtocol: 2,
    settledFindings: new Map([[D1, { obligationId: null, evidence: [`${FILE}:5`] }]]),
  };
  const relevance = {
    basis: 'regression' as const,
    source: `phase base: ${FILE}:5`,
    path: 'create accepts empty ids',
    failure: 'normalize throws on an empty id',
    impact: 'a supported request returns 500',
    evidence: [`${FILE}:5`],
    phaseBase: { before: 'the handler refused an empty id', after: 'it passes it through' },
  };
  const finding = { id: 'd3', blocking: true, text: 'again', anchor: `${FILE}:5` };

  it('a later regression compares the reviewed delivery with the repair', () => {
    expect(relevanceProblem({ ...finding, relevance }, context)).toContain('previous');
    const sinceReview = { before: 'the repair refused it', after: 'the second repair lets it in' };
    expect(
      relevanceProblem({ ...finding, relevance: { ...relevance, sinceReview } }, context),
    ).toBe(null);
  });

  it('a settled defect is reopened only on new evidence', () => {
    const sinceReview = { before: 'refused', after: 'let in' };
    const again = { ...finding, reopens: D1, relevance: { ...relevance, sinceReview } };
    expect(relevanceProblem(again, context)).toContain('new evidence');
    expect(
      relevanceProblem(
        { ...again, relevance: { ...again.relevance, evidence: ['src/other.ts:8'] } },
        context,
      ),
    ).toBeNull();
    expect(relevanceProblem({ ...again, obligationId: 'req.ids#1' }, context)).toContain(
      'reopen only a settled finding',
    );
  });
});

describe('records written before the change', () => {
  it('a failed entry that names its obligation and no basis still reads', () => {
    const old = {
      source: 'reviewer',
      reviewer: REVIEWER,
      producer: PRODUCER,
      obligationId: 'req.ids#1',
      ledgerDigest: 'sha256:list',
      deliveryRecordId: DELIVERY,
      reason: 'disputed',
      toHold: 'Refuse the empty id.',
      anchor: `${FILE}:5`,
      findingId: 'f1',
    };
    expect(failedEntrySchema.parse(old)).toEqual(old);
    expect(failedEntryIds([failedEntrySchema.parse(old)])).toEqual([
      'reviewer:developer:req.ids#1',
    ]);
  });

  it('a stored review keeps its suppressed-nit count; a new submit carries none', () => {
    const review = { verdict: 'approve', summary: ['Holds.'], findings: [] };
    const old = storedCodeReviewSchema.parse({ ...review, suppressedNitCount: 3 });
    expect(old.suppressedNitCount).toBe(3);
    expect(renderCodeReviewSummary(old)).toContain('+3 nit(s) suppressed by the cap.');
    expect(renderCodeReviewSummary(storedCodeReviewSchema.parse(review))).not.toContain('nit(s)');
    expect(
      submitCodeReviewGateSchema.parse({ ...review, suppressedNitCount: 3 }),
    ).not.toHaveProperty('suppressedNitCount');
  });
});
