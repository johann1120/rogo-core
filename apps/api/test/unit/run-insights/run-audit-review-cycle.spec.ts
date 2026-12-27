// The review cycle's live metrics (`audit@10`, verified-review-cycle 0.5) on fixture records:
// `gates.rounds@1` (review rounds per gate), `findings.origin@1` (each round-≥2 blocking finding a
// repeat, fix-introduced or missed), `fixes.bad@1` (fix-introduced findings per revise edit),
// `verdicts.flipped@1` (a verdict turned on an unchanged answer) and `findings.escaped@1` (a later
// gate disputed what an earlier one confirmed, counted per gate). Positive and negative cases, a
// first round alone, a 0-finding round; the per-gate numbers reach the audit under `audit@10` and
// never under `audit@9`.
//
// The fixture: detailed_design delivers (dd-1, its opening step `default-cr-4`) and its gate
// `default-cr-5` reviews it three rounds — L2 in each, an L3 panel member beside round 1 (a
// member's run is never read) — revising twice; the plan gate `default-cr-7` reviews the release
// plan and attests the detailed design's list once more. The detailed design answers three
// obligations, `dd.doc#1..#3`; its payload is a map of parts the fake contract reader diffs.
//
//   round 1   disputes #1 (must_fix c1 on `file src/a.ts`), confirms #2 and #3
//   revise 1  changes `file src/a.ts` (the fix) and `file src/b.ts`; #1's answer moves
//   round 2   c1 on #1 again (repeat), c2 on #2 at `file src/b.ts` (fix-introduced), c3 on #3 at
//             `summary` (missed); disputes all three — #2 and #3 on answers round 1 confirmed
//   revise 2  changes `file src/b.ts` and `summary`; every answer moves
//   round 3   no finding, confirms all three
//   plan gate disputes #2 (escaped from the design gate, a flip on the same record), confirms #3

import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { findingHistoryOf } from '../../../src/change-requests/core/review-protocol/finding-history.js';
import { reviewRevisionRecord } from '../../../src/change-requests/core/structured-contract/review-revision.js';
import type {
  AttemptView,
  RecordView,
} from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import {
  findingsEscaped,
  findingsEscapedV2,
} from '../../../src/run-insights/core/run-audit/checks/findings-escaped.js';
import { findingsOriginOf } from '../../../src/run-insights/core/run-audit/checks/findings-origin.js';
import { fixesBadOf } from '../../../src/run-insights/core/run-audit/checks/fixes-bad.js';
import {
  gatesRounds,
  gatesRoundsV2,
} from '../../../src/run-insights/core/run-audit/checks/gates-rounds.js';
import { reviewCycleOf } from '../../../src/run-insights/core/run-audit/checks/review-cycle.js';
import { verdictsFlipped } from '../../../src/run-insights/core/run-audit/checks/verdicts-flipped.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  NO_REVIEW_PROTOCOL_READS,
  type ReviewProtocolReads,
} from '../../../src/run-insights/core/run-audit/ports/ReviewProtocolReads.port.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { projectedReview } from '../../_helpers/finding-history.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { attemptOf, viewOf } from '../../fixtures/run-records/views.js';

type Row = Record<string, unknown>;

const DD = 'detailed_design';
const L2 = 'detailed_design_review_l2';
const L3 = 'detailed_design_review_l3';
const RP = 'release_planner';
const PR = 'plan_review_l2';
const DESIGN_GATE = 'default-cr-5';
const PLAN_GATE = 'default-cr-7';
const DESIGN_KEY = `${DD}@${DESIGN_GATE}`;
const PLAN_KEY = `${RP}@${PLAN_GATE}`;

// ── the fake contract reader: a payload's `parts` map, diffed by key; an anchor names its part ──

function partsOf(output: Readonly<Row>): Map<string, unknown> | null {
  const payload = output['payload'] as Row | undefined;
  const parts = payload?.['parts'];
  return parts !== null && typeof parts === 'object' ? new Map(Object.entries(parts)) : null;
}

const FAKE_READS: ReviewProtocolReads = {
  findingHistoryOf,
  changedParts(previous, next) {
    const before = partsOf(previous);
    const after = partsOf(next);
    if (before === null || after === null) return null;
    const keys = new Set([...before.keys(), ...after.keys()]);
    return [...keys].filter((key) => before.get(key) !== after.get(key));
  },
  partsChangedAt(anchor, _reviewed, changed) {
    return changed.filter((part) => part === anchor);
  },
  findingAnchorsOf(review) {
    const payload = review['payload'] as Row | undefined;
    const comments = payload?.['comments'];
    if (!Array.isArray(comments)) return null;
    return new Map(
      (comments as Row[]).map((c) => [
        c['id'] as string,
        (c['sectionId'] as string | null) ?? null,
      ]),
    );
  },
};

// ── the fixture ──────────────────────────────────────────────────────────────

const LEDGER = {
  digest: 'ledger-1',
  obligations: [1, 2, 3].map((n) => ({
    id: `dd.doc#${String(n)}`,
    documentId: 'dd.doc',
    n,
    level: 'must',
  })),
};

// The detailed design's output: its parts, and its answers to #1..#3 at the given locators.
function designOutput(parts: Record<string, string>, locators: [string, string, string]): Row {
  return {
    contractId: 'detailed_design@1',
    payload: { parts },
    obligationLedger: LEDGER,
    documentConformance: [
      {
        documentId: 'dd.doc',
        status: 'holds',
        items: locators.map((locator, i) => ({ n: i + 1, status: 'holds', locator })),
      },
    ],
  };
}

function design(id: string, stepKey: string, start: number, output: Row): AttemptView {
  return attemptOf({ activityType: DD, activityRecordId: id, stepKey, outputData: output }, start);
}

function attest(n: number, assessment: string, extra: Row = {}): Row {
  return {
    activityType: DD,
    documentId: 'dd.doc',
    obligationId: `dd.doc#${String(n)}`,
    assessment,
    reason: `${assessment} #${String(n)}`,
    ...extra,
  };
}

function mustFix(id: string, n: number, sectionId: string): Row {
  return {
    id,
    kind: 'must_fix',
    obligationId: `dd.doc#${String(n)}`,
    sectionId,
    comment: [`fix #${String(n)}`],
  };
}

function review(
  type: string,
  id: string,
  stepKey: string,
  start: number,
  rows: Row[],
  comments: Row[] = [],
  inputData: Row | null = null,
): AttemptView {
  return attemptOf(
    {
      activityType: type,
      activityRecordId: id,
      stepKey,
      inputData,
      outputData: {
        contractId: 'detailed_design_review@1',
        payload: { verdict: comments.length > 0 ? 'revise' : 'approve', comments },
        upstreamConformance: rows,
      },
    },
    start,
  );
}

const PARTS_1 = { summary: 's1', 'file src/a.ts': 'a1', 'file src/b.ts': 'b1' };
const PARTS_2 = { summary: 's1', 'file src/a.ts': 'a2', 'file src/b.ts': 'b2' };
const PARTS_3 = { summary: 's3', 'file src/a.ts': 'a2', 'file src/b.ts': 'b3' };

function firstRound(): AttemptView[] {
  return [
    design('dd-1', `default-cr-4--${DD}/cycle-1`, 0, designOutput(PARTS_1, ['a:1', 'b:1', 'c:1'])),
    review(
      L2,
      'l2-c1',
      `${DESIGN_GATE}--${L2}/cycle-1`,
      10,
      [attest(1, 'disputed'), attest(2, 'confirmed'), attest(3, 'confirmed')],
      [mustFix('c1', 1, 'file src/a.ts')],
    ),
    // A panel member beside round 1: never read, its dispute of #3 counts nowhere.
    review(
      L3,
      'l3-m1-c1',
      `${DESIGN_GATE}--${L3}~m1/cycle-1`,
      10,
      [attest(3, 'disputed')],
      [mustFix('m1', 3, 'summary')],
      { panel: { role: 'member', key: 'm1' } },
    ),
  ];
}

function designGate(): AttemptView[] {
  return [
    ...firstRound(),
    design(
      'dd-2',
      `${DESIGN_GATE}--${DD}/cycle-2`,
      20,
      designOutput(PARTS_2, ['a:2', 'b:1', 'c:1']),
    ),
    review(
      L2,
      'l2-c2',
      `${DESIGN_GATE}--${L2}/cycle-2`,
      30,
      [attest(1, 'disputed'), attest(2, 'disputed'), attest(3, 'disputed')],
      [
        mustFix('c1', 1, 'file src/a.ts'),
        mustFix('c2', 2, 'file src/b.ts'),
        mustFix('c3', 3, 'summary'),
        { id: 'c4', kind: 'suggestion', sectionId: 'file src/b.ts', comment: ['a nit'] },
      ],
    ),
    design(
      'dd-3',
      `${DESIGN_GATE}--${DD}/cycle-3`,
      40,
      designOutput(PARTS_3, ['a:3', 'b:3', 'c:3']),
    ),
    review(L2, 'l2-c3', `${DESIGN_GATE}--${L2}/cycle-3`, 50, [
      attest(1, 'confirmed'),
      attest(2, 'confirmed'),
      attest(3, 'confirmed'),
    ]),
  ];
}

function planGate(planRows: Row[]): AttemptView[] {
  return [
    attemptOf(
      {
        activityType: RP,
        activityRecordId: 'rp-1',
        stepKey: `default-cr-6--${RP}/cycle-1`,
        outputData: { contractId: 'release_plan@1', payload: { phases: [] } },
      },
      60,
    ),
    review(PR, 'pr-c1', `${PLAN_GATE}--${PR}/cycle-1`, 70, [
      { activityType: RP, documentId: 'rp.doc', assessment: 'confirmed', reason: 'ok' },
      ...planRows,
    ]),
  ];
}

function cycleView(planRows: Row[] = [attest(2, 'disputed'), attest(3, 'confirmed')]): RecordView {
  return viewOf({ attempts: [...designGate(), ...planGate(planRows)] });
}

const numbers = (rows: unknown) =>
  Object.fromEntries(
    (rows as { key: string; metric: string; value: number }[]).map((r) => [
      `${r.key} ${r.metric}`,
      r.value,
    ]),
  );

// ── gates.rounds@2 ────────────────────────────────────────────────────────

function approved(attempt: AttemptView): AttemptView {
  return { ...attempt, outputData: { ...attempt.outputData, decision: 'approved' } };
}

describe('gates.rounds@2', () => {
  it('keeps the first version’s rows and counts a handoff’s revises as send-backs', () => {
    const before = gatesRounds.run(cycleView());
    const result = gatesRoundsV2.run(cycleView());
    const kept = before.rows ?? [];
    expect(result.rows?.slice(0, kept.length)).toEqual(kept);
    expect(numbers(result.rows)).toMatchObject({
      [`${DESIGN_KEY} revises`]: 2,
      [`${DESIGN_KEY} reviewerRevisions`]: 0,
      [`${DESIGN_KEY} sendBacks`]: 2,
      [`${DESIGN_KEY} retries`]: 0,
      [`${PLAN_KEY} sendBacks`]: 0,
    });
    expect(result.metrics).toMatchObject({ ...before.metrics, reviewerRevisions: 0, sendBacks: 2 });
  });

  it('counts a reviewer’s published revision apart from a send-back, the approved round and a repeated attempt', () => {
    const published = design(
      'dd-2',
      `${DESIGN_GATE}--${DD}/cycle-2`,
      20,
      designOutput(PARTS_2, ['a:2', 'b:1', 'c:1']),
    );
    const fresh = approved(
      review(L2, 'l2-c2', `${DESIGN_GATE}--${L2}/cycle-2`, 30, [
        attest(1, 'confirmed'),
        attest(2, 'confirmed'),
        attest(3, 'confirmed'),
      ]),
    );
    const view = viewOf({
      attempts: [
        ...firstRound(),
        {
          ...published,
          inputData: { flowTurn: { role: 'publish', revisionId: 'l2-c1' } },
        },
        { ...fresh, status: 'failed', outputData: null },
        { ...fresh, key: 'l2-c2#2', attemptNumber: 2 },
      ],
    });
    const result = gatesRoundsV2.run(view);
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY} rounds`]: 2,
      [`${DESIGN_KEY} reviews`]: 2,
      [`${DESIGN_KEY} revises`]: 1,
      [`${DESIGN_KEY} reviewerRevisions`]: 1,
      [`${DESIGN_KEY} sendBacks`]: 0,
      [`${DESIGN_KEY} approvedRounds`]: 1,
      [`${DESIGN_KEY} retries`]: 1,
    });
    expect(result.metrics).toMatchObject({ reviewerRevisions: 1, sendBacks: 0 });
  });
});

const CODE_GATE = 'phase-1--default-phase-2';
const CODE_KEY = `developer@${CODE_GATE}`;
const REPORT = { summary: ['Fixed.'], steps: [{ step: 'S1', status: 'done' }] };

function developed(cycle: number, start: number, inputData: Row | null = null): AttemptView {
  const step = cycle === 1 ? 'phase-1--default-phase-1' : CODE_GATE;
  return attemptOf(
    {
      activityType: 'developer',
      activityRecordId: `dev-${String(cycle)}`,
      stepKey: `${step}--developer/cycle-${String(cycle)}`,
      inputData,
      outputData: { contractId: 'developer@1', identity: { side: 'doer' }, payload: REPORT },
    },
    start,
  );
}

const publishedFix = (cycle: number, start: number) =>
  developed(cycle, start, {
    flowTurn: { role: 'publish', producer: 'developer', revisionId: `cr-${String(cycle - 1)}` },
  });

function codeReview(cycle: number, start: number, outputData: Row): AttemptView {
  return attemptOf(
    {
      activityType: 'code_review_l1',
      activityRecordId: `cr-${String(cycle)}`,
      stepKey: `${CODE_GATE}--code_review_l1/cycle-${String(cycle)}`,
      inputData: { flowTurn: { role: 'review', producer: 'developer' } },
      outputData,
    },
    start,
  );
}

const fixed = (cycle: number, start: number) =>
  codeReview(cycle, start, { ...reviewRevisionRecord('code_review@1', REPORT) });

const approves = (cycle: number, start: number, upstreamConformance: Row[] = []) =>
  codeReview(cycle, start, {
    contractId: 'code_review@1',
    identity: { side: 'reviewer' },
    payload: { verdict: 'approve', comments: [] },
    decision: 'approved',
    upstreamConformance,
  });

const codeRounds = (attempts: AttemptView[]) =>
  numbers(gatesRoundsV2.run(viewOf({ attempts })).rows);

describe('gates.rounds@2 at the developer gate', () => {
  it('one fix is one reviewer revision, no send-back and one approved round', () => {
    const attested = { activityType: 'developer', documentId: 'd', assessment: 'confirmed' };
    for (const rows of [[], [attested]]) {
      expect(
        codeRounds([developed(1, 0), fixed(1, 10), publishedFix(2, 20), approves(2, 30, rows)]),
      ).toEqual({
        [`${CODE_KEY} rounds`]: 2,
        [`${CODE_KEY} reviews`]: 2,
        [`${CODE_KEY} revises`]: 1,
        [`${CODE_KEY} reviewerRevisions`]: 1,
        [`${CODE_KEY} sendBacks`]: 0,
        [`${CODE_KEY} approvedRounds`]: 1,
        [`${CODE_KEY} retries`]: 0,
      });
    }
  });

  it('a red check after a publish is one reviewer revision and one send-back', () => {
    expect(
      codeRounds([
        developed(1, 0),
        fixed(1, 10),
        publishedFix(2, 20),
        developed(3, 30),
        approves(3, 40),
      ]),
    ).toMatchObject({
      [`${CODE_KEY} rounds`]: 2,
      [`${CODE_KEY} revises`]: 2,
      [`${CODE_KEY} reviewerRevisions`]: 1,
      [`${CODE_KEY} sendBacks`]: 1,
      [`${CODE_KEY} approvedRounds`]: 1,
    });
  });

  it('counts the fixes of a gate no review has approved yet', () => {
    expect(
      codeRounds([developed(1, 0), fixed(1, 10), publishedFix(2, 20), fixed(2, 30)]),
    ).toMatchObject({
      [`${CODE_KEY} rounds`]: 2,
      [`${CODE_KEY} reviewerRevisions`]: 1,
      [`${CODE_KEY} approvedRounds`]: 0,
    });
  });

  it('leaves the first version’s reading of the same gate as it was', () => {
    const attempts = [developed(1, 0), fixed(1, 10), publishedFix(2, 20), approves(2, 30)];
    expect(numbers(gatesRounds.run(viewOf({ attempts })).rows)).toEqual({
      [`unknown@${CODE_GATE} rounds`]: 1,
      [`unknown@${CODE_GATE} reviews`]: 2,
      [`unknown@${CODE_GATE} revises`]: 0,
    });
  });
});

// ── gates.rounds@1 ────────────────────────────────────────────────────────

describe('gates.rounds@1', () => {
  it('counts the review rounds, reviews and revises of each gate', () => {
    const result = gatesRounds.run(cycleView());
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY} rounds`]: 3,
      [`${DESIGN_KEY} reviews`]: 3,
      [`${DESIGN_KEY} revises`]: 2,
      [`${PLAN_KEY} rounds`]: 1,
      [`${PLAN_KEY} reviews`]: 1,
      [`${PLAN_KEY} revises`]: 0,
    });
    expect(result.rows?.every((row) => row['scope'] === 'gate')).toBe(true);
    expect(result.metrics).toEqual({ gates: 2, rounds: 4, maxRounds: 3, gatesRevised: 1 });
  });

  it('counts a first round alone as one round, no revise', () => {
    const result = gatesRounds.run(viewOf({ attempts: firstRound() }));
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY} rounds`]: 1,
      [`${DESIGN_KEY} reviews`]: 1,
      [`${DESIGN_KEY} revises`]: 0,
    });
    expect(result.metrics).toMatchObject({ gates: 1, gatesRevised: 0 });
  });

  it('folds a verify-only round into the next review round', () => {
    // Revise 1 is followed by another revise before any review: one review round, two revises.
    const attempts = [
      ...firstRound(),
      design('dd-2', `${DESIGN_GATE}--${DD}/cycle-2`, 20, designOutput(PARTS_2, ['a', 'b', 'c'])),
      design('dd-3', `${DESIGN_GATE}--${DD}/cycle-3`, 30, designOutput(PARTS_3, ['a', 'b', 'c'])),
      review(L2, 'l2-c3', `${DESIGN_GATE}--${L2}/cycle-3`, 40, [attest(1, 'confirmed')]),
    ];
    expect(numbers(gatesRounds.run(viewOf({ attempts })).rows)).toMatchObject({
      [`${DESIGN_KEY} rounds`]: 2,
      [`${DESIGN_KEY} revises`]: 2,
    });
  });

  it('reads a change-request-scope review’s phase producer by its activity type', () => {
    // The final review attests the phase's developer by its prior-output key, `developer@phase-1`.
    const attempts = [
      attemptOf(
        { activityType: RP, activityRecordId: 'rp-1', stepKey: `default-cr-6--${RP}/cycle-1` },
        0,
      ),
      attemptOf(
        {
          activityType: 'developer',
          activityRecordId: 'dev-1',
          stepKey: 'phase-1--default-phase-1--developer/cycle-1',
        },
        10,
      ),
      attemptOf(
        {
          activityType: 'cr_reviewer',
          activityRecordId: 'crr-1',
          stepKey: 'default-cr-9--cr_reviewer/cycle-1',
          outputData: {
            upstreamConformance: [
              {
                activityType: 'developer@phase-1',
                documentId: 'x',
                obligationId: 'x#1',
                assessment: 'confirmed',
              },
              { activityType: RP, documentId: 'rp.doc', assessment: 'confirmed' },
            ],
          },
        },
        20,
      ),
    ];
    expect(numbers(gatesRounds.run(viewOf({ attempts })).rows)).toEqual({
      'developer@default-cr-9 rounds': 1,
      'developer@default-cr-9 reviews': 1,
      'developer@default-cr-9 revises': 0,
    });
  });

  it('is not applicable to a run with no review', () => {
    expect(gatesRounds.run(viewOf()).status).toBe('not_applicable');
    const doerOnly = viewOf({ attempts: firstRound().slice(0, 1) });
    expect(gatesRounds.run(doerOnly)).toMatchObject({ status: 'not_applicable', rows: [] });
  });
});

// ── findings.origin@1 ────────────────────────────────────────────────────

function projectedRounds(rows: AttemptView[]) {
  return reviewCycleOf(viewOf({ attempts: rows }), FAKE_READS).at(0)?.rounds;
}

describe('findings.origin@1', () => {
  const check = findingsOriginOf(FAKE_READS);
  it('keeps exact decisions and never treats another blocker on the same obligation as a repeat', () => {
    const attempts = designGate()
      .filter((attempt) => attempt.activityType !== L3)
      .slice(0, 4)
      .map((attempt) => {
        if (attempt.activityType !== L2) return attempt;
        return {
          ...attempt,
          outputData: projectedReview(
            L2,
            DD,
            attempt.activityRecordId,
            attempt.activityRecordId === 'l2-c1' ? undefined : 'l2-c1',
          ).outputData,
        };
      });

    expect(
      projectedRounds(attempts.slice(0, 2))
        ?.at(0)
        ?.findings.map((f) => f.history?.owner),
    ).toEqual(['doer', 'doer']);
    const rounds = projectedRounds(attempts);
    expect(rounds?.at(0)?.findings.map((f) => [f.history?.id, f.history?.status])).toEqual([
      ['finding:l2-c1:a', 'closed'],
      ['finding:l2-c1:b', 'not_closed'],
    ]);
    expect(rounds?.at(1)?.findings.map((f) => f.origin)).toEqual(['repeat', 'missed']);
  });

  it('classifies round 2 repeat, fix-introduced and missed; round 1 initial; a 0-finding round 0', () => {
    const result = check.run(cycleView());
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY}#1 blocking_findings`]: 1,
      [`${DESIGN_KEY}#1 initial`]: 1,
      [`${DESIGN_KEY}#2 blocking_findings`]: 3,
      [`${DESIGN_KEY}#2 repeat`]: 1,
      [`${DESIGN_KEY}#2 fix_introduced`]: 1,
      [`${DESIGN_KEY}#2 missed`]: 1,
      [`${DESIGN_KEY}#2 origin_unknown`]: 0,
      [`${DESIGN_KEY}#3 blocking_findings`]: 0,
      [`${DESIGN_KEY}#3 repeat`]: 0,
      [`${DESIGN_KEY}#3 fix_introduced`]: 0,
      [`${DESIGN_KEY}#3 missed`]: 0,
      [`${DESIGN_KEY}#3 origin_unknown`]: 0,
      [`${PLAN_KEY}#1 blocking_findings`]: 0,
      [`${PLAN_KEY}#1 initial`]: 0,
    });
    expect(result.rows?.every((row) => row['scope'] === 'gate_round')).toBe(true);
    expect(result.metrics).toEqual({
      gates: 2,
      laterRounds: 2,
      initial: 1,
      laterFindings: 3,
      repeat: 1,
      fixIntroduced: 1,
      missed: 1,
      unknown: 0,
    });
  });

  it('counts a repeat first: a dispute the fix touched is still that dispute', () => {
    // c1 names #1, disputed in round 1, at `file src/a.ts`, which revise 1 changed.
    expect(numbers(check.run(cycleView()).rows)).toMatchObject({
      [`${DESIGN_KEY}#2 repeat`]: 1,
      [`${DESIGN_KEY}#2 fix_introduced`]: 1,
    });
  });

  it('counts unknown, never a guess, when the contracts cannot say what changed', () => {
    const result = findingsOriginOf(NO_REVIEW_PROTOCOL_READS).run(cycleView());
    expect(result.metrics).toMatchObject({ repeat: 1, fixIntroduced: 0, missed: 0, unknown: 2 });
  });

  it('counts a finding anchored nowhere as missed', () => {
    const attempts = designGate().map((attempt) =>
      attempt.activityRecordId === 'l2-c2'
        ? review(
            L2,
            'l2-c2',
            `${DESIGN_GATE}--${L2}/cycle-2`,
            30,
            [],
            [{ id: 'c9', kind: 'must_fix', obligationId: 'dd.doc#2', comment: ['x'] }],
          )
        : attempt,
    );
    expect(check.run(viewOf({ attempts })).metrics).toMatchObject({ missed: 1, fixIntroduced: 0 });
  });

  it('classifies nothing in a first round alone', () => {
    const result = check.run(viewOf({ attempts: firstRound() }));
    expect(result.status).toBe('pass');
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY}#1 blocking_findings`]: 1,
      [`${DESIGN_KEY}#1 initial`]: 1,
    });
    expect(result.metrics).toMatchObject({ laterRounds: 0, laterFindings: 0 });
  });

  it('is not applicable to a run with no review', () => {
    expect(check.run(viewOf()).status).toBe('not_applicable');
  });
});

// ── fixes.bad@1 ──────────────────────────────────────────────────────────

describe('fixes.bad@1', () => {
  const check = fixesBadOf(FAKE_READS);

  it('counts fix-introduced findings per revise edit, per round and per gate', () => {
    const result = check.run(cycleView());
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(result.rows).toEqual(
      expect.arrayContaining([
        { scope: 'gate_round', key: `${DESIGN_KEY}#2`, metric: 'edits', value: 2 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#2`, metric: 'bad_fixes', value: 1 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#2`, metric: 'bad_fix_rate', value: 0.5 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#3`, metric: 'edits', value: 2 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#3`, metric: 'bad_fixes', value: 0 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#3`, metric: 'bad_fix_rate', value: 0 },
        { scope: 'gate', key: DESIGN_KEY, metric: 'edits', value: 4 },
        { scope: 'gate', key: DESIGN_KEY, metric: 'bad_fixes', value: 1 },
        { scope: 'gate', key: DESIGN_KEY, metric: 'bad_fix_rate', value: 0.25 },
      ]),
    );
    expect(result.rows).toHaveLength(9);
    expect(result.metrics).toEqual({
      revises: 2,
      revisesUnknown: 0,
      edits: 4,
      badFixes: 1,
      badFixRate: 0.25,
    });
  });

  it('leaves a revise it cannot read out of the rate', () => {
    const result = fixesBadOf(NO_REVIEW_PROTOCOL_READS).run(cycleView());
    expect(result.metrics).toEqual({ revises: 2, revisesUnknown: 2, edits: 0, badFixes: 0 });
    expect(result.rows).toEqual([
      { scope: 'gate', key: DESIGN_KEY, metric: 'edits', value: 0 },
      { scope: 'gate', key: DESIGN_KEY, metric: 'bad_fixes', value: 0 },
    ]);
  });

  it('is not applicable without a revise: a first round alone', () => {
    expect(check.run(viewOf({ attempts: firstRound() }))).toMatchObject({
      status: 'not_applicable',
      rows: [],
    });
  });
});

// ── verdicts.flipped@1 ───────────────────────────────────────────────────

const stamped = (digest: string) => ({ citedFiles: [{ path: 'src/b.ts', digest }] });
const twoRounds = (second: string): RecordView =>
  viewOf({
    attempts: [
      design('dd-1', `default-cr-4--${DD}/cycle-1`, 0, designOutput(PARTS_1, ['a', 'b', 'c'])),
      review(L2, 'l2-c1', `${DESIGN_GATE}--${L2}/cycle-1`, 10, [
        attest(2, 'confirmed', stamped('d1')),
      ]),
      design('dd-2', `${DESIGN_GATE}--${DD}/cycle-2`, 20, designOutput(PARTS_2, ['a2', 'b', 'c'])),
      review(L2, 'l2-c2', `${DESIGN_GATE}--${L2}/cycle-2`, 30, [
        attest(2, 'disputed', stamped(second)),
      ]),
    ],
  });

describe('verdicts.flipped@1', () => {
  it('finds a verdict turned on the same answer, across rounds and across gates', () => {
    const result = verdictsFlipped.run(cycleView());
    expect(result.status).toBe('fail');
    // #2 and #3: confirmed in round 1, disputed in round 2 on unchanged answers. #2 again: round 3
    // confirmed it on dd-3, the plan gate disputed it on that same record. #1's answer moved each
    // time, and round 3's confirms came after every answer moved.
    expect(
      result.findings.map((f) => f.key).toSorted((a = '', b = '') => a.localeCompare(b)),
    ).toEqual([
      `${DD}:dd.doc#2@${DESIGN_KEY}#2`,
      `${DD}:dd.doc#2@${PLAN_KEY}#1`,
      `${DD}:dd.doc#3@${DESIGN_KEY}#2`,
    ]);
    expect(result.findings[0]).toMatchObject({
      category: 'verdict_flipped',
      severity: 'minor',
      step: L2,
    });
    expect(result.metrics).toMatchObject({
      flips: 3,
      filesChecked: 0,
      filesUnchecked: 3,
      acrossGates: 1,
      acrossRounds: 2,
    });
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY} flips`]: 2,
      [`${DESIGN_KEY} flips_files_checked`]: 0,
      [`${PLAN_KEY} flips`]: 1,
      [`${PLAN_KEY} flips_files_checked`]: 0,
    });
  });

  it('never counts two reviews of one round disagreeing as a flip', () => {
    // The panel member's dispute in round 1 is not read either.
    const result = verdictsFlipped.run(
      viewOf({
        attempts: [
          ...firstRound(),
          // A second reviewer of round 1 disputing what L2 confirmed: disagreement, not a flip.
          review(
            'detailed_design_review_security',
            'sec-c1',
            `${DESIGN_GATE}--detailed_design_review_security/cycle-1`,
            12,
            [attest(2, 'disputed')],
          ),
        ],
      }),
    );
    expect(result.status).toBe('not_applicable');
    expect(result.findings).toEqual([]);
    expect(result.rows).toEqual([]);
  });

  it('checks the cited files where both rows carry the stamp', () => {
    expect(verdictsFlipped.run(twoRounds('d1')).metrics).toMatchObject({
      flips: 1,
      filesChecked: 1,
    });
    // The file moved: the reviewer judged other bytes, no flip.
    expect(verdictsFlipped.run(twoRounds('d2'))).toMatchObject({
      status: 'pass',
      metrics: expect.objectContaining({ compared: 1, flips: 0 }),
    });
  });

  it('is not applicable to a first round alone, or to no review', () => {
    expect(verdictsFlipped.run(viewOf({ attempts: firstRound() })).status).toBe('not_applicable');
    expect(verdictsFlipped.run(viewOf()).status).toBe('not_applicable');
  });
});

// ── findings.escaped@1 ───────────────────────────────────────────────────

describe('findings.escaped@1', () => {
  it('counts what a later gate disputed after an earlier gate confirmed it, on the earlier gate', () => {
    const result = findingsEscaped.run(cycleView());
    expect(result.status).toBe('fail');
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'finding_escaped',
        severity: 'minor',
        step: L2,
        key: `${DD}:dd.doc#2@${DESIGN_KEY}`,
      }),
    ]);
    expect(result.rows).toEqual([
      { scope: 'gate', key: DESIGN_KEY, metric: 'escaped', value: 1 },
      { scope: 'gate', key: PLAN_KEY, metric: 'escapes_caught', value: 1 },
    ]);
    expect(result.metrics).toEqual({ compared: 2, escaped: 1, gatesLeaking: 1 });
  });

  it('finds no escape when the later gate agrees, or disputes what the earlier one disputed', () => {
    const agrees = findingsEscaped.run(cycleView([attest(2, 'confirmed'), attest(3, 'confirmed')]));
    expect(agrees).toMatchObject({ status: 'pass', findings: [], rows: [] });
    // Round 1 alone disputed #1; a later gate disputing #1 again is no escape.
    const stillDisputed = findingsEscaped.run(
      viewOf({ attempts: [...firstRound(), ...planGate([attest(1, 'disputed')])] }),
    );
    expect(stillDisputed).toMatchObject({ status: 'pass', findings: [] });
  });

  it('never counts a dispute within the gate as an escape', () => {
    // Round 1 confirmed #2, round 2 disputed it: the gate caught it itself.
    const result = findingsEscaped.run(viewOf({ attempts: designGate() }));
    expect(result).toMatchObject({ status: 'not_applicable', findings: [] });
  });

  it('is not applicable to a run with one gate', () => {
    expect(findingsEscaped.run(viewOf({ attempts: firstRound() })).status).toBe('not_applicable');
    expect(findingsEscaped.run(viewOf()).status).toBe('not_applicable');
  });
});

// The design gate's round-3 review recorded one escape (5.7): #1 on `summary`, unchanged since
// round 2 — and #4, a second, on `file src/b.ts`.
const recordedEscape = (n: number, target: string): Row => ({
  source: 'reviewer',
  reviewer: L2,
  producer: DD,
  obligationId: `dd.doc#${String(n)}`,
  ledgerDigest: 'l',
  deliveryRecordId: 'dd-3',
  reason: `escaped #${String(n)}`,
  toHold: `hold #${String(n)}`,
  anchor: target,
  findingId: `e${String(n)}`,
  target,
});
function withEscapes(attempts: AttemptView[], escapes: Row[]): AttemptView[] {
  return attempts.map((attempt) =>
    attempt.activityRecordId === 'l2-c3'
      ? { ...attempt, outputData: { ...attempt.outputData, escapedFindings: escapes } }
      : attempt,
  );
}

describe('findings.escaped@2 (verified-review-cycle 7.3)', () => {
  it('counts the escapes a gate recorded itself on that gate, beside what a later gate disputed after it confirmed', () => {
    const view = viewOf({
      attempts: withEscapes(
        [...designGate(), ...planGate([attest(2, 'disputed'), attest(3, 'confirmed')])],
        [recordedEscape(1, 'summary'), recordedEscape(4, 'file src/b.ts')],
      ),
    });
    const result = findingsEscapedV2.run(view);
    expect(result.status).toBe('fail');
    expect(numbers(result.rows)).toEqual({
      [`${DESIGN_KEY} escaped`]: 3,
      [`${DESIGN_KEY} escaped_recorded`]: 2,
      [`${PLAN_KEY} escapes_caught`]: 1,
    });
    expect(result.metrics).toEqual({ compared: 2, escaped: 3, recorded: 2, gatesLeaking: 1 });
    expect(result.findings.map((finding) => finding.key)).toEqual([
      `${DD}:dd.doc#2@${DESIGN_KEY}`,
      `${DD}:dd.doc#1@${DESIGN_KEY}#summary`,
      `${DD}:dd.doc#4@${DESIGN_KEY}#file src/b.ts`,
    ]);
    // @1 is unchanged by them: it counts the later gate's dispute alone.
    expect(findingsEscaped.run(view).metrics).toEqual({ compared: 2, escaped: 1, gatesLeaking: 1 });
  });

  it('counts an obligation once per gate when a later gate disputes what the gate recorded as escaped', () => {
    const view = viewOf({
      attempts: withEscapes(
        [...designGate(), ...planGate([attest(2, 'disputed'), attest(3, 'confirmed')])],
        [recordedEscape(2, 'file src/b.ts')],
      ),
    });
    expect(numbers(findingsEscapedV2.run(view).rows)).toMatchObject({
      [`${DESIGN_KEY} escaped`]: 1,
      [`${DESIGN_KEY} escaped_recorded`]: 1,
    });
  });

  it('is applicable to one gate that recorded an escape, and gives @1’s result without one', () => {
    const one = findingsEscapedV2.run(
      viewOf({ attempts: withEscapes(designGate(), [recordedEscape(1, 'summary')]) }),
    );
    expect(one.status).toBe('fail');
    expect(numbers(one.rows)).toEqual({
      [`${DESIGN_KEY} escaped`]: 1,
      [`${DESIGN_KEY} escaped_recorded`]: 1,
    });
    expect(findingsEscapedV2.run(cycleView()).rows).toEqual(findingsEscaped.run(cycleView()).rows);
    expect(findingsEscapedV2.run(viewOf()).status).toBe('not_applicable');
  });
});

// ── in the audit ─────────────────────────────────────────────────────────

const logger = pino({ level: 'silent' });
const now = (): Date => new Date('2026-11-04T12:00:00.000Z');

async function auditUnder(set: string) {
  const records = new InMemoryRunRecordStore();
  const analyses = new InMemoryAnalysisStore(now);
  const analysis = new RunAnalysisService({
    reader: records,
    catalog: records,
    snapshots: { snapshot: () => Promise.resolve(null) },
    analyses,
    findings: analyses,
    checks: registerAuditChecks(new CheckRegistry(), { reviewProtocol: FAKE_READS }),
    logger,
  });
  const audits = new RunAuditService({
    checks: analysis,
    store: new InMemoryRunAuditStore({ now }),
    logger,
    now,
  });
  const { recordId } = await writeFixtureRecord(records, {
    customerId: '6f1d1c1e-0000-4000-8000-000000000001',
    attempts: cycleView().attempts.map((attempt) => ({
      id: attempt.activityRecordId,
      activityType: attempt.activityType,
      status: attempt.status,
      ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
      extra: {
        completedAt: attempt.completedAt,
        outputData: attempt.outputData,
        inputData: { ...attempt.inputData, stepKey: attempt.stepKey },
      },
    })),
  });
  return audits.auditRecord(recordId, set, { rebuild: true });
}

describe('the review cycle in the audit', () => {
  it('lands the per-gate numbers under audit@10, beside the run numbers', async () => {
    const audit = await auditUnder('audit@10');
    expect(audit?.complete).toBe(true);
    expect(audit?.errored).toBe(0);
    const checks = new Map(audit?.checks.map((c) => [c.checkId, c]));
    expect(checks.get('gates.rounds@1')).toMatchObject({ status: 'pass', severity: 'advisory' });
    expect(checks.get('findings.origin@1')?.metrics).toMatchObject({ fixIntroduced: 1 });
    expect(checks.get('fixes.bad@1')?.metrics).toMatchObject({ badFixRate: 0.25 });
    expect(checks.get('verdicts.flipped@1')).toMatchObject({
      status: 'fail',
      severity: 'advisory',
    });
    expect(checks.get('findings.escaped@1')).toMatchObject({
      status: 'fail',
      severity: 'advisory',
    });
    const gate = audit?.numbers.filter((n) => n.scope === 'gate' || n.scope === 'gate_round') ?? [];
    expect(gate).toEqual(
      expect.arrayContaining([
        { scope: 'gate', key: DESIGN_KEY, metric: 'rounds', value: 3 },
        { scope: 'gate', key: DESIGN_KEY, metric: 'escaped', value: 1 },
        { scope: 'gate', key: PLAN_KEY, metric: 'escapes_caught', value: 1 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#2`, metric: 'fix_introduced', value: 1 },
        { scope: 'gate_round', key: `${DESIGN_KEY}#2`, metric: 'bad_fix_rate', value: 0.5 },
      ]),
    );
    // No two checks write the same number.
    const keys = gate.map((n) => `${n.scope} ${n.key} ${n.metric}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(audit?.numbers.some((n) => n.scope === 'run')).toBe(true);
  });

  it('keeps none of them under audit@9', async () => {
    const audit = await auditUnder('audit@9');
    expect(audit?.checks.map((c) => c.checkId)).not.toContain('gates.rounds@1');
    expect(audit?.numbers.filter((n) => n.scope === 'gate' || n.scope === 'gate_round')).toEqual(
      [],
    );
  });
});
