// The design bench's report builder and comparison (design-levels-adoption 0.3; re-homed in
// run-insights/core/bench by post-deploy-bench 0.1, its meaning unchanged), on recorded
// `cr:timing` output — CR-20's, as production reported it (`test/fixtures/design-bench/`) — and
// hand-made records. No model, no database.

import { describe, expect, it } from 'vitest';
import type { CrNumbers } from '../../../../src/run-insights/core/bench/framework/domain.js';
import { lastVerdict } from '../../../../src/run-insights/core/bench/framework/protocol.js';
import {
  median,
  spreadNamed,
  spreadOf,
} from '../../../../src/run-insights/core/bench/framework/summary.js';
import {
  buildDesignReport as buildReport,
  designNumbersOf,
  renderDesignComparison as renderComparison,
  renderDesignReport as renderReport,
} from '../../../../src/run-insights/core/bench/registry.js';
import { FULL, RECORDS, recorded, timingOf } from '../../../_helpers/design-bench-cr20.js';

describe('design bench — one change request’s numbers', () => {
  it('reads CR-20’s recorded design steps: wall clock, cost, tokens and rejected submits', () => {
    const cr = designNumbersOf({
      scenario: FULL,
      timing: timingOf(recorded.rows),
      records: RECORDS,
      targetSha: 'abc123def456',
    });
    const design = recorded.rows.filter(
      (row) => !['request_intake', 'design_triage'].includes(row.activityType),
    );
    expect(cr.designWallMs).toBe(design.reduce((sum, row) => sum + row.wallMs, 0));
    // CR-20's design steps alone, laid end to end (its 2h 39m also holds triage and the gaps).
    expect(Math.round(cr.designWallMs / 60_000)).toBe(137);
    expect(cr.costUsd).toBeCloseTo(43.86, 2);
    expect(cr.rejectedSubmits).toBe(7);
    expect(cr.tokensIn).toBe(design.reduce((sum, row) => sum + row.tokensInput, 0));
    expect(cr.levels.solution_architect.rounds).toBe(2);
    expect(cr.levels.detailed_design.rounds).toBe(2);
  });

  it('per level: the last delivery’s claims, obligations and failure rows; revise comments by kind', () => {
    const cr = designNumbersOf({
      scenario: FULL,
      timing: timingOf(recorded.rows),
      records: RECORDS,
      targetSha: null,
    });
    expect(cr.levels.solution_architect).toMatchObject({
      claims: 2,
      obligations: 7,
      failureMatrixRows: null,
      reviseCommentKinds: { defect: 2, question: 1 },
      belowLevelComments: 1,
    });
    // The failed later record is not a delivery.
    expect(cr.levels.detailed_design).toMatchObject({
      claims: 94,
      obligations: 65,
      failureMatrixRows: 15,
    });
  });

  it('the input it ran on, and whether the depth was the scenario’s', () => {
    const cr = designNumbersOf({
      scenario: FULL,
      timing: timingOf(recorded.rows),
      records: RECORDS,
      targetSha: 'abc123def456',
    });
    expect(cr.input).toEqual({
      depth: 'full',
      requirementCount: 2,
      targetSha: 'abc123def456',
      documentProfile: ['check.doc-0', 'check.doc-1'],
    });
    expect(cr.depthMatched).toBe(true);
    const minimal = designNumbersOf({
      scenario: { ...FULL, expectedDepth: 'minimal' },
      timing: timingOf(recorded.rows),
      records: RECORDS,
      targetSha: null,
    });
    expect(minimal.depthMatched).toBe(false);
  });

  it('a seeded row is the seed’s, not this run’s: left out', () => {
    const cr = designNumbersOf({
      scenario: FULL,
      timing: timingOf(recorded.rows, new Set(['solution_architect', 'design_review_l3'])),
      records: RECORDS,
      targetSha: null,
    });
    expect(cr.levels.solution_architect.rounds).toBe(0);
    expect(cr.rejectedSubmits).toBe(4);
  });

  it('a CR with no detailed design has no detailed-design numbers', () => {
    const cr = designNumbersOf({
      scenario: FULL,
      timing: timingOf(recorded.rows.filter((row) => !row.activityType.startsWith('detailed'))),
      records: RECORDS.filter((r) => r.activityType !== 'detailed_design'),
      targetSha: null,
    });
    expect(cr.levels.detailed_design).toMatchObject({
      claims: null,
      obligations: null,
      failureMatrixRows: null,
      rounds: 0,
    });
  });
});

describe('design bench — a label’s report and the comparison', () => {
  const one = designNumbersOf({
    scenario: FULL,
    timing: timingOf(recorded.rows),
    records: RECORDS,
    targetSha: 'aaa',
  });
  const cheaper: CrNumbers = { ...one, crNumber: 21, costUsd: 20, designWallMs: 60 * 60_000 };
  const offDepth: CrNumbers = { ...one, crNumber: 22, costUsd: 999, depthMatched: false };

  it('median and spread over the runs whose depth matched; a mismatched run is counted apart', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(spreadOf([5, null, 1])).toEqual({ median: 3, min: 1, max: 5, n: 2 });
    const report = buildReport({
      label: 'baseline',
      date: '2026-11-07',
      runsPerScenario: 3,
      scenarios: [FULL],
      crs: [one, cheaper, offDepth],
      failures: [{ scenario: 'rogo-mvp-test/readme-status', reason: 'run 1: FAIL' }],
    });
    const [summary] = report.scenarios;
    expect(summary?.runs).toBe(3);
    expect(summary?.depthMismatched).toBe(1);
    expect(spreadNamed(summary, 'costUsd')).toMatchObject({ min: 20, n: 2 });
    expect(spreadNamed(summary, 'costUsd')?.max).toBeCloseTo(43.86, 2);
    expect(spreadNamed(summary, 'ddClaims')).toMatchObject({ median: 94, n: 2 });
    const md = renderReport(report);
    expect(md).toContain('# Design bench — baseline (2026-11-07)');
    expect(md).toContain('| rogo-mvp-test/invoice-reminders (full) | 2/3 |');
    expect(md).toContain('CR-22');
    expect(md).toContain('left out');
    expect(md).toContain('- rogo-mvp-test/readme-status: run 1: FAIL');
  });

  it('two reports side by side: each median and the change, with the inputs beside them', () => {
    const a = buildReport({
      label: 'baseline',
      date: '2026-11-07',
      runsPerScenario: 1,
      scenarios: [FULL],
      crs: [one],
      failures: [],
    });
    const b = buildReport({
      label: 'final',
      date: '2026-11-20',
      runsPerScenario: 1,
      scenarios: [FULL],
      crs: [{ ...cheaper, input: { ...one.input, targetSha: 'bbb' } }],
      failures: [],
    });
    const text = renderComparison(a, b);
    expect(text).toContain('baseline (2026-11-07) vs final (2026-11-20)');
    expect(text).toMatch(
      /\| rogo-mvp-test\/invoice-reminders \| costUsd \| 43\.8\d \| 20 \| -23\.8\d \|/,
    );
    expect(text).toContain('target aaa');
    expect(text).toContain('target bbb');
  });
});

describe('design bench — a cr-test child’s verdict', () => {
  it('is the JSON block at the end of its output, the timing table above it ignored', () => {
    const output = [
      '12:00:00 status: (new) → designing',
      'CR-21 timing',
      '{ not json',
      '{',
      '  "verdict": "STOPPED",',
      '  "crId": "c-1",',
      '  "crNumber": 21',
      '}',
      '',
    ].join('\n');
    expect(lastVerdict(output)).toEqual({ verdict: 'STOPPED', crId: 'c-1', crNumber: 21 });
    expect(lastVerdict('no verdict at all')).toBeNull();
  });
});
