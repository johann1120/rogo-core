// CR-20's recorded design steps (`test/fixtures/design-bench/cr20-timing.json`, production's
// `cr_timing` of 2026-11-06) as a `TimingReport`, and the hand-made activity records the design
// bench's specs read beside it (post-deploy-bench 0.5): one input for the numbers spec, the
// framework specs and the golden.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type {
  TimingReport,
  TimingRow,
} from '../../src/change-requests/core/timing/timing-report.js';
import type {
  BenchRecord,
  BenchScenario,
} from '../../src/run-insights/core/bench/framework/domain.js';

interface RecordedRow {
  activityType: string;
  cycle: number;
  wallMs: number;
  submits: number;
  rejected: number;
  tokensInput: number;
  tokensOutput: number;
  costUsd: number;
  startedAt: number;
  completedAt: number;
}

export const recorded = JSON.parse(
  // The fixture's path is this helper's own, not input.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  readFileSync(path.join(import.meta.dirname, '../fixtures/design-bench/cr20-timing.json'), 'utf8'),
) as { crNumber: number; crId: string; rows: RecordedRow[] };

export function timingOf(
  rows: RecordedRow[],
  seeded: ReadonlySet<string> = new Set(),
): TimingReport {
  return {
    crNumber: recorded.crNumber,
    crId: recorded.crId,
    rows: rows.map(
      (row) =>
        ({
          activityType: row.activityType,
          cycle: row.cycle,
          wallMs: row.wallMs,
          submits: row.submits,
          rejected: row.rejected,
          tokensInput: row.tokensInput,
          tokensOutput: row.tokensOutput,
          cost: { usd: row.costUsd },
          startedAt: new Date(row.startedAt),
          completedAt: new Date(row.completedAt),
          seeded: seeded.has(row.activityType),
        }) as unknown as TimingRow,
    ),
  } as unknown as TimingReport;
}

export const FULL: BenchScenario = {
  scenario: 'rogo-mvp-test/invoice-reminders',
  expectedDepth: 'full',
};

// `success`, as the executor writes a delivered record.
export function record(activityType: string, createdAt: string, payload: unknown): BenchRecord {
  return { activityType, status: 'success', createdAt, outputData: { payload } };
}

const conformance = (...items: number[]) =>
  items.map((count, at) => ({
    documentId: `check.doc-${String(at)}`,
    status: 'holds',
    items: Array.from({ length: count }, (_, n) => ({ n: n + 1, status: 'holds' })),
  }));

export const RECORDS: BenchRecord[] = [
  record('request_intake', '2026-11-06T00:00:00Z', { requirements: [{ id: 'R1' }, { id: 'R2' }] }),
  // As the triage's contract stores it: `depth` hoisted beside the payload.
  {
    activityType: 'design_triage',
    status: 'success',
    createdAt: '2026-11-06T00:01:00Z',
    outputData: { depth: 'full', payload: { rigor: {} } },
  },
  // A panel member's delivery, then the consolidated one: the later is the level's.
  record('solution_architect', '2026-11-06T00:02:00Z', { claims: [1, 2, 3, 4, 5] }),
  record('solution_architect', '2026-11-06T00:03:00Z', {
    claims: [1, 2],
    documentConformance: conformance(3, 4),
  }),
  record('design_review_l3', '2026-11-06T00:04:00Z', {
    verdict: 'revise',
    comments: [{ kind: 'defect' }, { kind: 'defect' }, { kind: 'question' }],
  }),
  record('design_review_l3', '2026-11-06T00:05:00Z', {
    verdict: 'approve',
    comments: [{ kind: 'note_down' }],
  }),
  record('detailed_design', '2026-11-06T00:06:00Z', {
    claims: Array.from({ length: 94 }, (_, n) => n),
    documentConformance: conformance(40, 25),
    analyses: { failureMatrix: Array.from({ length: 15 }, () => ({})) },
  }),
  { ...record('detailed_design', '2026-11-06T00:07:00Z', {}), status: 'failed' },
];
