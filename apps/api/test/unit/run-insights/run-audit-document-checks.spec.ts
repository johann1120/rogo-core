// The audit's document checks (_plans/cr-retro/run-audit-service.md, 2.1) over fixture views:
// each one passes, fails with the finding it should (its step and key), and is not applicable
// where the record holds nothing it is about. Judged per activity record by its last attempt.

import { describe, expect, it } from 'vitest';

import { documentLedger } from '../../../src/run-insights/core/run-audit/checks/document-ledger.js';
import { documentsDisputed } from '../../../src/run-insights/core/run-audit/checks/documents-disputed.js';
import { documentsFreshFallback } from '../../../src/run-insights/core/run-audit/checks/documents-fresh-fallback.js';
import { documentsMissing } from '../../../src/run-insights/core/run-audit/checks/documents-missing.js';
import { documentsNotChecked } from '../../../src/run-insights/core/run-audit/checks/documents-not-checked.js';
import { documentsTruncated } from '../../../src/run-insights/core/run-audit/checks/documents-truncated.js';
import { documentsUnanswered } from '../../../src/run-insights/core/run-audit/checks/documents-unanswered.js';
import { documentsUnattested } from '../../../src/run-insights/core/run-audit/checks/documents-unattested.js';
import {
  attemptOf,
  attestationOf,
  claimOf,
  deliveryOf,
  viewOf,
} from '../../fixtures/run-records/views.js';

const BLOCKING_A = deliveryOf([
  ['rule.a', 'blocking'],
  ['std.b', 'advisory'],
]);

// A producer that claimed rule.a, and a later design review that attested it.
function producer(over?: Parameters<typeof attemptOf>[0]) {
  return attemptOf(
    {
      documentsDelivered: BLOCKING_A,
      outputData: {
        documentConformance: [claimOf('rule.a'), claimOf('std.b', 'checked', 'advisory')],
      },
      ...(over ?? { activityType: 'solution_architect' }),
    },
    0,
    10,
  );
}

function reviewer(upstream: Record<string, unknown>[], delivery = BLOCKING_A) {
  return attemptOf(
    {
      activityType: 'design_review',
      documentsDelivered: delivery,
      outputData: { documentConformance: [], upstreamConformance: upstream },
    },
    20,
    5,
  );
}

describe('documents.unanswered@1', () => {
  it('is not applicable when no step was given a blocking document', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          documentsDelivered: deliveryOf([['std.b', 'advisory']]),
        }),
      ],
    });
    expect(documentsUnanswered.run(view).status).toBe('not_applicable');
  });

  it('passes when the step that was given it got an allow, a failed first try retried', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', status: 'failed', documentsDelivered: BLOCKING_A }),
        attemptOf(
          { activityType: 'developer', attemptNumber: 2, documentsDelivered: BLOCKING_A },
          6,
        ),
      ],
    });
    expect(documentsUnanswered.run(view)).toEqual({ status: 'pass', findings: [] });
  });

  it('fails per blocking document of a record whose last attempt never got an allow', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', status: 'failed', documentsDelivered: BLOCKING_A }),
      ],
    });
    const result = documentsUnanswered.run(view);
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'document_unanswered',
        severity: 'major',
        step: 'developer',
        key: 'rule.a',
        evidence: [expect.objectContaining({ attempt: 'developer-rec#1' })],
      }),
    ]);
  });
});

describe('documents.missing@1', () => {
  it('is not applicable when no allowed step was given a blocking document', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', status: 'failed', documentsDelivered: BLOCKING_A }),
      ],
    });
    expect(documentsMissing.run(view).status).toBe('not_applicable');
  });

  it('fails for an allowed step that files no conformance rows at all (rogo-admin parity)', () => {
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', documentsDelivered: BLOCKING_A, outputData: {} }),
      ],
    });
    const result = documentsMissing.run(view);
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({ step: 'developer', key: 'rule.a', category: 'document_missing' }),
    ]);
  });

  it('passes when every blocking document has a row', () => {
    expect(documentsMissing.run(viewOf({ attempts: [producer()] })).status).toBe('pass');
  });

  it('fails for a blocking document with no row', () => {
    const view = viewOf({
      attempts: [
        producer({
          activityType: 'release_planner',
          outputData: { documentConformance: [claimOf('std.b', 'checked', 'advisory')] },
        }),
      ],
    });
    const result = documentsMissing.run(view);
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'document_missing',
        step: 'release_planner',
        key: 'rule.a',
        severity: 'major',
      }),
    ]);
  });
});

describe('documents.not_checked@1', () => {
  it('is not applicable with no allowed step that files rows', () => {
    const view = viewOf({
      attempts: [producer({ activityType: 'solution_architect', status: 'failed' })],
    });
    expect(documentsNotChecked.run(view).status).toBe('not_applicable');
  });

  it('passes when every blocking row was verified, whatever an advisory row says', () => {
    const view = viewOf({
      attempts: [
        producer({
          activityType: 'solution_architect',
          outputData: {
            documentConformance: [claimOf('rule.a'), claimOf('std.b', 'not_checked', 'advisory')],
          },
        }),
      ],
    });
    expect(documentsNotChecked.run(view).status).toBe('pass');
  });

  it('fails for a blocking row the gate did not verify', () => {
    const view = viewOf({
      attempts: [
        producer({
          activityType: 'solution_architect',
          outputData: { documentConformance: [claimOf('rule.a', 'not_checked')] },
        }),
      ],
    });
    expect(documentsNotChecked.run(view).findings).toEqual([
      expect.objectContaining({
        category: 'document_not_checked',
        step: 'solution_architect',
        key: 'rule.a',
      }),
    ]);
  });
});

describe('documents.truncated@1', () => {
  it('is not applicable when no step was delivered documents', () => {
    expect(
      documentsTruncated.run(viewOf({ attempts: [attemptOf({ activityType: 'developer' })] }))
        .status,
    ).toBe('not_applicable');
  });

  it('passes when nothing was cut', () => {
    expect(documentsTruncated.run(viewOf({ attempts: [producer()] })).status).toBe('pass');
  });

  it('fails per document the cap dropped, advisory', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'code_review',
          documentsDelivered: deliveryOf([['rule.a', 'blocking']], { truncated: ['rule.c'] }),
        }),
      ],
    });
    expect(documentsTruncated.run(view)).toEqual({
      status: 'fail',
      findings: [
        expect.objectContaining({
          category: 'document_truncated',
          step: 'code_review',
          key: 'rule.c',
          severity: 'minor',
        }),
      ],
    });
  });
});

describe('documents.fresh_fallback@1', () => {
  it('is not applicable when no step was delivered documents', () => {
    expect(documentsFreshFallback.run(viewOf()).status).toBe('not_applicable');
  });

  it('passes on a pinned delivery', () => {
    expect(documentsFreshFallback.run(viewOf({ attempts: [producer()] })).status).toBe('pass');
  });

  it('fails when a pinned step fell back to a fresh profile, naming why', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          documentsDelivered: deliveryOf([['rule.a', 'blocking']], {
            mode: 'fresh',
            fallbackReason: 'docs/cr-7/documents-profile.json not on disk',
          }),
        }),
      ],
    });
    const [finding] = documentsFreshFallback.run(view).findings;
    expect(finding).toMatchObject({
      category: 'document_fresh_fallback',
      step: 'developer',
      key: 'pinned_profile',
    });
    expect(finding?.title).toContain('not on disk');
  });
});

describe('documents.disputed@1', () => {
  it('is not applicable when no review attested anything', () => {
    expect(documentsDisputed.run(viewOf({ attempts: [producer()] })).status).toBe('not_applicable');
  });

  it('passes when the latest attestation confirmed, though an earlier one disputed', () => {
    const later = attemptOf(
      {
        activityType: 'design_review',
        activityRecordId: 'design_review-rec-2',
        outputData: { upstreamConformance: [attestationOf('solution_architect', 'rule.a')] },
      },
      30,
      5,
    );
    const view = viewOf({
      attempts: [
        producer(),
        reviewer([attestationOf('solution_architect', 'rule.a', 'disputed')]),
        later,
      ],
    });
    expect(documentsDisputed.run(view).status).toBe('pass');
  });

  it("fails on the producer's step when a review disputed its claim", () => {
    const view = viewOf({
      attempts: [
        producer(),
        reviewer([
          attestationOf(
            'solution_architect',
            'rule.a',
            'disputed',
            'the cited file does not exist',
          ),
        ]),
      ],
    });
    const [finding] = documentsDisputed.run(view).findings;
    expect(finding).toMatchObject({
      category: 'document_disputed',
      severity: 'major',
      step: 'solution_architect',
      key: 'rule.a',
    });
    expect(finding?.title).toContain('the cited file does not exist');
  });
});

describe('documents.unattested@1', () => {
  it('is not applicable when no producer made a blocking claim', () => {
    const view = viewOf({
      attempts: [attemptOf({ activityType: 'developer', documentsDelivered: BLOCKING_A })],
    });
    expect(documentsUnattested.run(view).status).toBe('not_applicable');
  });

  it('passes when a later review attested the claim, and when no review ran after it', () => {
    const attested = viewOf({
      attempts: [producer(), reviewer([attestationOf('solution_architect', 'rule.a')])],
    });
    expect(documentsUnattested.run(attested).status).toBe('pass');
    expect(documentsUnattested.run(viewOf({ attempts: [producer()] })).status).toBe('pass');
  });

  it('fails when a later review left the claim unattested, and says when it never saw it', () => {
    const skipped = documentsUnattested.run(viewOf({ attempts: [producer(), reviewer([])] }));
    expect(skipped.findings).toEqual([
      expect.objectContaining({
        category: 'document_unattested',
        step: 'solution_architect',
        key: 'rule.a',
      }),
    ]);
    expect(skipped.findings[0]?.title).toContain('attested by no later review');

    const capped = documentsUnattested.run(
      viewOf({
        attempts: [
          producer(),
          reviewer(
            [],
            deliveryOf([], {
              claimsNotDelivered: [{ activityType: 'solution_architect', documentId: 'rule.a' }],
            }),
          ),
        ],
      }),
    );
    expect(capped.findings[0]?.title).toContain('not delivered to design_review');
  });
});

// review-panels 3.6: an attestation lands on the latest record of the attested type that had
// started — never a panel member's, whose output is one input to its consolidator. That holds for
// `audit@2`'s fold (`no_members`); `audit@1`'s (`every_run`) stays as it was before panels, a
// member's record any run (review-panels-run-audit-folds.spec.ts).
describe('the document ledger under audit@2: a panel member is never the producer an attestation lands on', () => {
  const PANEL_TYPE = 'code_review_l2';

  function claimant(activityRecordId: string, start: number, inputData: Record<string, unknown>) {
    return attemptOf(
      {
        activityType: PANEL_TYPE,
        activityRecordId,
        inputData,
        documentsDelivered: BLOCKING_A,
        outputData: { documentConformance: [claimOf('rule.a')] },
      },
      start,
      5,
    );
  }

  const attester = attemptOf(
    {
      activityType: 'integration_review',
      documentsDelivered: BLOCKING_A,
      outputData: {
        documentConformance: [],
        upstreamConformance: [attestationOf(PANEL_TYPE, 'rule.a', 'disputed', 'no such file')],
      },
    },
    20,
    5,
  );
  const consolidator = claimant('consolidator-rec', 0, {
    panel: { role: 'consolidator', keys: ['m1'], memberRecordIds: ['member-rec'] },
  });
  // Started after the consolidator and before the attestation: the latest of its type by start.
  const member = claimant('member-rec', 5, { panel: { role: 'member', key: 'm1' } });

  function attestedRecords(attempts: ReturnType<typeof attemptOf>[]): string[] {
    return documentLedger(viewOf({ attempts }), 'no_members')
      .entries.filter((e) => e.attestation !== null)
      .map((e) => e.producer.activityRecordId);
  }

  it("lands on the consolidator's record, not a member's that started later", () => {
    expect(attestedRecords([consolidator, member, attester])).toEqual(['consolidator-rec']);
  });

  it("lands on a single agent's record (no panel key) as before", () => {
    const single = claimant('single-rec', 0, { stepKey: `${PANEL_TYPE}/cycle-1` });
    expect(attestedRecords([single, member, attester])).toEqual(['single-rec']);
  });

  it('lands nowhere when only a member of the type ran', () => {
    expect(attestedRecords([member, attester])).toEqual([]);
  });
});
