// `pnpm cr:timing` gains disputes per step (design-review-convergence 7.9): from each record's
// stored output, how many obligations a review attested and which it disputed, and how many of its
// submits were refused for a blocking finding off the list. A doer's row has none; a review from
// before the ledger is counted by document.

import { describe, expect, it } from 'vitest';

import type { TimingRecordSource, TimingSource } from '../../../scripts/cr-timing.js';
import { buildTimingReport, renderTiming } from '../../../scripts/cr-timing.js';
import { stepDisputesOf } from '../../../src/change-requests/core/timing/disputes.js';

const REVIEW_OUTPUT = {
  upstreamConformance: [
    {
      activityType: 'solution_architect',
      documentId: 'chk.retry',
      obligationId: 'chk.retry#1',
      assessment: 'confirmed',
    },
    {
      activityType: 'solution_architect',
      documentId: 'chk.retry',
      obligationId: 'chk.retry#2',
      assessment: 'disputed',
      reason: 'no bound',
    },
    {
      activityType: 'solution_architect',
      documentId: 'std.api',
      obligationId: 'std.api#1',
      assessment: 'disputed',
    },
  ],
};
const REFUSALS = [
  { kind: 'gate', issues: [], codes: ['blocking_finding_off_list'] },
  { kind: 'gate', issues: [], codes: ['blocking_finding_not_disputed', 'verdict_must_send_back'] },
  { kind: 'schema', issues: [], codes: ['invalid_type'] },
];

describe('stepDisputesOf', () => {
  it("counts a review's attestations, its disputes by obligation and its off-list refusals", () => {
    expect(stepDisputesOf(REVIEW_OUTPUT, REFUSALS)).toEqual({
      attested: 3,
      disputed: ['chk.retry#2', 'std.api#1'],
      offListRefusals: 2,
    });
  });

  it('reads a pre-ledger attestation by its document, and a doer as none', () => {
    expect(
      stepDisputesOf(
        {
          upstreamConformance: [
            { activityType: 'solution_architect', documentId: 'rule.a', assessment: 'disputed' },
          ],
        },
        null,
      ),
    ).toEqual({ attested: 1, disputed: ['rule.a'], offListRefusals: 0 });
    expect(stepDisputesOf({ documentConformance: [] }, [])).toBeNull();
    expect(stepDisputesOf(null, null)).toBeNull();
    // Refused for off-list findings, though the stored output (a failed run's draft) attests nothing.
    expect(stepDisputesOf({}, REFUSALS)).toEqual({ attested: 0, disputed: [], offListRefusals: 2 });
  });
});

function record(
  over: Partial<TimingRecordSource> & Pick<TimingRecordSource, 'id' | 'activityType'>,
): TimingRecordSource {
  return {
    phaseId: null,
    status: 'success',
    attemptNumber: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    submitAttempts: null,
    lastRejection: null,
    submitRejections: null,
    sessionPath: null,
    timing: null,
    trigger: null,
    deploySha: null,
    captureReadyAt: null,
    startedAt: new Date('2026-10-15T10:00:00Z'),
    completedAt: new Date('2026-10-15T10:05:00Z'),
    agentId: null,
    agent: null,
    ...over,
  };
}

function source(records: TimingRecordSource[]): TimingSource {
  return {
    cr: { id: 'cr-1', crNumber: 5, title: 'Charge cards', status: 'completed' },
    records,
    phases: [],
    turns: [],
    sessions: [],
    ownRequests: [],
    routeRequests: [],
    panelAgents: new Map(),
    toolStats: new Map(),
    lastRejections: new Map(),
  };
}

describe('the DISPUTES block', () => {
  it('lists each review step that attested, with the obligations it disputed', () => {
    const report = buildTimingReport(
      source([
        record({
          id: 'sa',
          activityType: 'solution_architect',
          outputData: { documentConformance: [] },
        }),
        record({
          id: 'dr',
          activityType: 'design_review_l1',
          outputData: REVIEW_OUTPUT,
          submitRejections: REFUSALS,
          startedAt: new Date('2026-10-15T10:06:00Z'),
          completedAt: new Date('2026-10-15T10:09:00Z'),
        }),
      ]),
    );
    expect(report.rows.map((r) => r.disputes ?? null)).toEqual([
      null,
      { attested: 3, disputed: ['chk.retry#2', 'std.api#1'], offListRefusals: 2 },
    ]);
    const text = renderTiming(report);
    expect(text).toContain(
      'DISPUTES (attested · disputed · refused off-list) — 2 disputed across 1 review steps',
    );
    expect(text).toMatch(/ {2}design_review_l1 +3 +2 +2 {2}chk\.retry#2, std\.api#1/);
  });

  it('prints no block when no step attested anything', () => {
    const report = buildTimingReport(source([record({ id: 'dev', activityType: 'developer' })]));
    expect(renderTiming(report)).not.toContain('DISPUTES');
  });
});
