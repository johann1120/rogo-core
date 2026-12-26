import { expect, it } from 'vitest';
import {
  jobs,
  schedule,
  type Trial,
} from '../../../../src/run-insights/core/activity-replay/test-plans/batch.js';
import { compare } from '../../../../src/run-insights/core/activity-replay/test-plans/compare.js';

const names = ['first@1', 'second@1', 'third@1'];
const selections = new Map(
  names.map((name) => [
    name,
    { case: name, record: 'e4b893c3-cb8f-4142-b5fa-e0bfed843bd6', attempt: 1 },
  ]),
);
const p = { scenarios: names, trials: 3, parallel: 2 };
const queue = jobs(p, selections);
const result = {
  status: 'completed',
  tokens: null,
  cost: null,
  caseDigest: 'shared',
  fidelity: 'matched',
  evidence: { checks: [{ passed: false }] },
} as const;
it('starts one of each before repeating and bounds concurrency under failure', async () => {
  const rows: Trial[] = [];
  let active = 0,
    peak = 0;
  const snapshot = { digest: 'x' };
  const started: string[] = [];
  await schedule(
    queue,
    2,
    snapshot,
    new AbortController().signal,
    async (job, core) => {
      expect(core).toBe(snapshot);
      started.push(job.scenario);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (job.scenario === names[1]) throw new Error('trial failed');
      return result;
    },
    (row) => {
      rows.push(row);
      return Promise.resolve();
    },
  );
  expect(peak).toBe(2);
  expect(started.slice(0, 3)).toEqual(names);
  expect(rows.filter((r) => r.status === 'failed')).toHaveLength(3);
  expect(rows).toHaveLength(9);
  expect(() => jobs({ ...p, scenarios: [...names, 'first@1'] }, selections)).toThrow();
});
it('retains finished results and cancels queued repetitions', async () => {
  const stop = new AbortController();
  const saved: Trial[] = [];
  await schedule(
    queue,
    1,
    {},
    stop.signal,
    () => Promise.resolve(result),
    (row) => {
      saved.push(row);
      stop.abort();
      return Promise.resolve();
    },
  );
  expect(saved).toHaveLength(1);
});
it('weights unequal samples equally and exposes a regression amid improvement', () => {
  const rows = queue.map((job) => ({ ...job, ...result, elapsedMs: 1 }));
  const baseline: Trial[] = rows
    .filter((r) => r.iteration <= names.indexOf(r.scenario) + 1)
    .map((r) => ({
      ...r,
      status:
        r.scenario === names[0] || (r.scenario === names[1] && r.iteration === 1)
          ? 'completed'
          : 'failed',
    }));
  const candidate: Trial[] = rows.map((r) => ({
    ...r,
    status: r.scenario === names[0] ? 'failed' : 'completed',
  }));
  const report = compare(baseline, candidate);
  expect(report.completion.before).toBe(0.5);
  expect(report.completion.after).toBeCloseTo(2 / 3);
  expect(report.pairs[0]?.regression).toBe(true);
  expect(report.spend.after.total).toBeNull();
  expect(report.pairs[0]?.before.rows[0]?.evidence).toEqual(result.evidence);
  expect(
    compare(
      baseline,
      candidate.map((r) => ({ ...r, selection: { ...r.selection, attempt: 2 } })),
    ).completion.scenarios,
  ).toBe(0);
});

it('keeps dry preparation failures out of model completion rates', () => {
  const rows = queue.map((job) => ({
    ...job,
    ...result,
    status: 'failed' as const,
    elapsedMs: 10,
  }));
  const report = compare(
    rows,
    rows.map((r) => ({ ...r, elapsedMs: 15 })),
    false,
  );
  expect(report.completion.scenarios).toBe(0);
  expect(report.pairs[0]?.differences).toEqual({ elapsedMs: 5, cost: null, tokens: null });
});
