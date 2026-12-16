// The coverage gauge (design-review-convergence 7.10): per run, `run.coverage@1`'s facts — the
// areas and files changed with the obligations scoped to each, the findings no obligation covers
// and the submits refused for one; across runs, `coverageReport` — uncovered code (checked against
// the catalog as it is now when given), off-list groups and candidate rules, dead obligations and
// level drift.

import { describe, expect, it } from 'vitest';

import {
  coverageOf,
  functionalAreaListFactsOf,
} from '../../../src/run-insights/core/run-audit/checks/coverage.js';
import { classifiedAreasOf } from '../../../src/run-insights/core/run-audit/checks/obligation-reads.js';
import {
  runCoverage,
  runCoverageV2,
} from '../../../src/run-insights/core/run-audit/checks/run-coverage.js';
import {
  type CoverageInput,
  coverageReport,
  type ObligationStats,
  renderCoverageReport,
} from '../../../src/run-insights/core/run-audit/coverage-report.js';
import { obligationView } from '../../fixtures/run-records/obligation-view.js';

describe('run.coverage@1', () => {
  it('says which changed areas and files no scoped must/explain obligation reached', () => {
    const facts = coverageOf(obligationView());
    const code = facts
      .filter((f) => f.kind === 'area' || f.kind === 'path')
      .map((f) => [f.kind, f.key, f.source, f.reached, f.generic, f.uncovered]);
    expect(code).toEqual([
      // chk.retry#1..3 are scoped to billing; std.api (architect and developer) is unscoped.
      ['area', 'billing', 'classified', 3, 2, false],
      ['area', 'notifications', 'classified', 0, 2, true],
      ['area', 'web', 'touched', 0, 2, true],
      // rule.log's path prefix, and chk.retry through the change's billing area.
      ['path', 'apps/api/src/billing/charge.ts', null, 4, 2, false],
      ['path', 'apps/web/src/billing/Pay.tsx', null, 0, 2, true],
    ]);
  });

  it('lists the findings no obligation covers, and the submits refused for one', () => {
    const facts = coverageOf(obligationView()).filter(
      (f) => f.kind === 'off_list' || f.kind === 'refused',
    );
    expect(
      facts.map((f) => [f.kind, f.key, f.activityType, f.area, f.concern, f.weight, f.detail]),
    ).toEqual([
      [
        'off_list',
        'dr-1#1/c2',
        'design_review_l1',
        'billing',
        'general',
        'question',
        'Is the webhook signed?',
      ],
      [
        'off_list',
        'sec#1/c1',
        'design_review_security',
        'billing',
        'security',
        'must_fix',
        'Sign the webhook.',
      ],
      // A code finding's area is the one area of the change that touched its file.
      [
        'off_list',
        'cr-1#1/f1',
        'code_review_l1',
        'billing',
        'general',
        'minor',
        'The name says nothing.',
      ],
      [
        'refused',
        'sec#1/1/blocking_finding_off_list',
        'design_review_security',
        'billing',
        'security',
        'blocking_finding_off_list',
        null,
      ],
    ]);
    expect(facts.every((f) => f.listed === true)).toBe(true);
  });

  it('reads coverage as unknown, never uncovered, when no delivery kept its scopes', () => {
    const view = obligationView();
    for (const attempt of view.attempts) {
      const delivered = attempt.documentsDelivered;
      if (delivered !== null) delete delivered['scopes'];
    }
    const code = coverageOf(view).filter((f) => f.kind === 'area' || f.kind === 'path');
    expect(code.length).toBe(5);
    expect(code.every((f) => f.uncovered === null && f.reached === null)).toBe(true);
  });

  it('never fails, and counts what it found', () => {
    const result = runCoverage.run(obligationView());
    expect(result).toMatchObject({
      status: 'pass',
      findings: [],
      metrics: { rows: 9, uncovered: 3, offList: 3, refused: 1 },
    });
    expect(runCoverage.run(obligationView())).toEqual(result);
  });
});

// `run.coverage@2` (15-functional-domain-gates, "Drift"): `@1`'s rows and the CR functional area
// list's — what each revision added and dropped, and by whom; and each functional area the change
// landed in that the last list misses (which stage missed it).
describe('run.coverage@2', () => {
  const REVISIONS = [
    {
      revision: 1,
      revisedBy: 'cr_intake',
      entries: [{ status: 'existing', functionalAreaId: 'billing', role: 'primary', reason: 'r' }],
      dropped: [],
      changes: { added: ['billing'], dropped: [], changed: [] },
    },
    {
      revision: 2,
      revisedBy: 'solution_architect',
      entries: [
        { status: 'existing', functionalAreaId: 'billing', role: 'primary', reason: 'r' },
        { status: 'existing', functionalAreaId: 'notifications', role: 'touched', reason: 'r' },
      ],
      dropped: [{ functionalAreaId: 'styling', reason: 'no output changes' }],
      changes: { added: ['notifications'], dropped: ['styling'], changed: [] },
    },
  ];

  it('folds each revision’s adds and drops, and the areas the change landed in off the last list', () => {
    const view = { ...obligationView(), functionalAreaList: REVISIONS };
    expect(
      functionalAreaListFactsOf(view).map((f) => [f.kind, f.key, f.activityType, f.area, f.detail]),
    ).toEqual([
      ['fa_added', '1:billing', 'cr_intake', 'billing', null],
      ['fa_added', '2:notifications', 'solution_architect', 'notifications', null],
      ['fa_dropped', '2:styling', 'solution_architect', 'styling', 'no output changes'],
      [
        'fa_off_list',
        'web',
        'developer',
        'web',
        'the change landed here; the last functional area list does not name it',
      ],
    ]);
    const outcome = runCoverageV2.run(view);
    expect(outcome.status).toBe('pass');
    expect(outcome.metrics).toMatchObject({
      functionalAreasAdded: 2,
      functionalAreasDropped: 1,
      functionalAreasMissed: 1,
    });
    // `@1`'s rows first, unchanged.
    expect(outcome.rows?.slice(0, coverageOf(view).length)).toEqual(runCoverage.run(view).rows);
  });

  it('reads the classification off the list’s last revision, and has nothing to add without one', () => {
    const view = { ...obligationView(), functionalAreaList: REVISIONS };
    expect(classifiedAreasOf(view)).toEqual([
      { area: 'billing', role: 'primary' },
      { area: 'notifications', role: 'touched' },
    ]);
    expect(functionalAreaListFactsOf(obligationView())).toEqual([]);
  });
});

function row(over: Partial<CoverageInput> & Pick<CoverageInput, 'kind' | 'key'>): CoverageInput {
  return {
    changeRequestId: 'cr-1',
    crNumber: 1,
    activityType: null,
    area: null,
    concern: null,
    weight: null,
    detail: null,
    uncovered: null,
    ...over,
  };
}

function stats(
  over: Partial<ObligationStats> & Pick<ObligationStats, 'obligationId'>,
): ObligationStats {
  return {
    producer: 'solution_architect',
    documentId: over.obligationId.split('#')[0] ?? over.obligationId,
    level: 'must',
    runs: 4,
    notApplicable: 0,
    disputes: 0,
    resolved: 0,
    disputedAtSeal: 0,
    ...over,
  };
}

describe('the coverage report across runs', () => {
  const coverage: CoverageInput[] = [
    row({ kind: 'area', key: 'notifications', uncovered: true }),
    row({
      kind: 'area',
      key: 'notifications',
      uncovered: true,
      changeRequestId: 'cr-2',
      crNumber: 2,
    }),
    row({ kind: 'area', key: 'billing', uncovered: false }),
    row({
      kind: 'path',
      key: 'apps/web/src/Pay.tsx',
      uncovered: true,
      crNumber: 2,
      changeRequestId: 'cr-2',
    }),
    row({ kind: 'area', key: 'old', uncovered: null }),
    row({
      kind: 'off_list',
      key: 'a',
      area: 'billing',
      concern: 'security',
      weight: 'question',
      detail: 'Signed?',
    }),
    row({
      kind: 'off_list',
      key: 'b',
      area: 'billing',
      concern: 'security',
      weight: 'suggestion',
      changeRequestId: 'cr-2',
      crNumber: 2,
    }),
    row({
      kind: 'refused',
      key: 'c',
      area: 'billing',
      concern: 'security',
      weight: 'blocking_finding_off_list',
      changeRequestId: 'cr-2',
      crNumber: 2,
    }),
    row({ kind: 'off_list', key: 'd', area: 'web', concern: 'general', weight: 'minor' }),
  ];

  it('groups uncovered code, and off-list findings by area and concern; a recurring group is a candidate', () => {
    const report = coverageReport({ coverage, stats: [] });
    expect(report.changeRequests).toBe(2);
    expect(report.uncovered).toEqual([
      { kind: 'area', key: 'notifications', crNumbers: [1, 2], coveredNowBy: null },
      { kind: 'path', key: 'apps/web/src/Pay.tsx', crNumbers: [2], coveredNowBy: null },
    ]);
    expect(report.offList).toEqual([
      {
        area: 'billing',
        concern: 'security',
        findings: 2,
        refused: 1,
        crNumbers: [1, 2],
        weights: { blocking_finding_off_list: 1, question: 1, suggestion: 1 },
        examples: ['Signed?'],
        candidate: true,
      },
      expect.objectContaining({ area: 'web', concern: 'general', findings: 1, candidate: false }),
    ]);
  });

  it('finds dead obligations and level drift', () => {
    const report = coverageReport({
      coverage,
      stats: [
        stats({ obligationId: 'chk.a#1', notApplicable: 4 }),
        stats({ obligationId: 'chk.a#2', notApplicable: 4, disputes: 1 }),
        stats({ obligationId: 'chk.a#3', notApplicable: 2, runs: 2 }),
        stats({ obligationId: 'std.b#1', level: 'explain', runs: 3 }),
        stats({ obligationId: 'std.b#2', level: 'explain', runs: 2, disputes: 1 }),
        stats({
          obligationId: 'std.b#2',
          level: 'explain',
          runs: 2,
          disputes: 1,
          producer: 'developer',
        }),
        stats({ obligationId: 'std.b#3', level: 'explain', runs: 10, disputes: 1 }),
        stats({ obligationId: 'ref.c#1', level: 'guideline', notApplicable: 4 }),
      ],
    });
    expect(report.dead).toEqual([
      {
        obligationId: 'chk.a#1',
        documentId: 'chk.a',
        level: 'must',
        runs: 4,
        why: 'always_not_applicable',
      },
    ]);
    expect(report.drift).toEqual([
      {
        obligationId: 'std.b#1',
        documentId: 'std.b',
        runs: 3,
        disputes: 0,
        drift: 'never_disputed',
      },
      // Summed over its producers: 2 disputes in 4 runs.
      {
        obligationId: 'std.b#2',
        documentId: 'std.b',
        runs: 4,
        disputes: 2,
        drift: 'often_disputed',
      },
    ]);
  });

  it('checks uncovered code against the catalog now, and lists owed obligations never given', () => {
    const report = coverageReport({
      coverage,
      stats: [stats({ obligationId: 'chk.a#1' })],
      catalog: {
        obligations: [
          {
            id: 'chk.a#1',
            documentId: 'chk.a',
            level: 'must',
            functionalAreas: [],
            paths: [],
            excludePaths: [],
          },
          {
            id: 'chk.n#1',
            documentId: 'chk.n',
            level: 'must',
            functionalAreas: ['messaging'],
            paths: [],
            excludePaths: [],
          },
          {
            id: 'ref.g#1',
            documentId: 'ref.g',
            level: 'guideline',
            functionalAreas: ['notifications'],
            paths: [],
            excludePaths: [],
          },
          {
            id: 'std.w#1',
            documentId: 'std.w',
            level: 'explain',
            functionalAreas: [],
            paths: ['apps/web'],
            excludePaths: ['apps/web/src'],
          },
        ],
        // notifications is a child of messaging.
        meets: (area) => (area === 'notifications' ? ['notifications', 'messaging'] : [area]),
      },
    });
    expect(report.uncovered).toEqual([
      { kind: 'area', key: 'notifications', crNumbers: [1, 2], coveredNowBy: ['chk.n'] },
      // std.w covers apps/web but excludes apps/web/src.
      { kind: 'path', key: 'apps/web/src/Pay.tsx', crNumbers: [2], coveredNowBy: [] },
    ]);
    expect(report.dead.map((d) => [d.obligationId, d.why])).toEqual([
      ['chk.n#1', 'never_given'],
      ['std.w#1', 'never_given'],
    ]);
  });

  it('prints every section', () => {
    const text = renderCoverageReport(coverageReport({ coverage, stats: [] }));
    expect(text).toContain('Coverage over 2 audited change requests');
    expect(text).toContain('area  notifications  (CR-1, CR-2)');
    expect(text).toContain('CANDIDATE RULE  billing · security: 2 findings, 1 refused');
    expect(text).toContain('      - Signed?');
    expect(text).toContain('DEAD OBLIGATIONS (0)\n  none');
    expect(text).toContain('LEVEL DRIFT (0)\n  none');
  });
});
