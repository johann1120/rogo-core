import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { selectAttempt } from '../../src/run-insights/core/activity-replay/manifest.js';
import {
  evaluateTrial,
  resolvedAssignment,
} from '../../src/run-insights/core/activity-replay/result.js';
import {
  type Job,
  jobs,
  type plan,
  type Scenario,
  scenario,
  schedule,
  type Trial,
  trial,
} from '../../src/run-insights/core/activity-replay/test-plans/batch.js';
import { compare } from '../../src/run-insights/core/activity-replay/test-plans/compare.js';
import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import type { Bank } from './bank.js';
import { prepare, type Saved } from './prepare.js';
import { buildCoreSnapshot, captureCoreSnapshot } from './snapshot.js';

export async function expand(bank: Bank, p: z.infer<typeof plan>) {
  const selections = new Map<string, Scenario>();
  for (const ref of p.scenarios)
    selections.set(ref, scenario.parse(await bank.get('scenario', ref)));
  return jobs(p, selections);
}
export async function inventory(bank: Bank, queue: Job[]) {
  const cases = new Map<string, Saved>();
  const selections = new Map<string, unknown>();
  for (const job of queue) {
    if (selections.has(job.scenario)) continue;
    const s = job.selection;
    const saved = cases.get(s.case) ?? (await bank.open(s.case));
    cases.set(s.case, saved);
    const a = selectAttempt(saved.manifest.attempts, s.record, s.attempt);
    selections.set(job.scenario, {
      ...s,
      instance: saved.manifest.instance,
      step: a.step,
      assignment: a.execution,
      gaps: a.gaps,
    });
  }
  return { cases, summary: { trials: queue.length, selections: Object.fromEntries(selections) } };
}
const report = z.object({
  core: z.unknown(),
  elapsedMs: z.number(),
  rows: z.array(trial),
  live: z.boolean(),
});
const pairReport = z.looseObject({
  kind: z.literal('pair'),
  core: z.string(),
  developer: z.string(),
  reviewer: z.string(),
  rounds: z.int(),
  decision: z.enum(['approved', 'rejected']),
  firstPass: z.boolean(),
  revisions: z.int(),
  elapsedMs: z.number(),
  tokens: z.number().nullable(),
  cost: z.number().nullable(),
});
export function comparePairs(before: unknown, after: unknown) {
  const baseline = pairReport.parse(before);
  const candidate = pairReport.parse(after);
  if (
    baseline.developer !== candidate.developer ||
    baseline.reviewer !== candidate.reviewer ||
    baseline.rounds !== candidate.rounds
  )
    throw new Error('Pair inputs or round limits differ');
  return {
    baseline,
    candidate,
    differences: {
      approved:
        Number(candidate.decision === 'approved') - Number(baseline.decision === 'approved'),
      firstPass: Number(candidate.firstPass) - Number(baseline.firstPass),
      revisions: candidate.revisions - baseline.revisions,
      elapsedMs: candidate.elapsedMs - baseline.elapsedMs,
      tokens:
        candidate.tokens === null || baseline.tokens === null
          ? null
          : candidate.tokens - baseline.tokens,
      cost:
        candidate.cost === null || baseline.cost === null ? null : candidate.cost - baseline.cost,
    },
  };
}

export async function comparison(bank: Bank, left: string, right: string) {
  const before = await bank.get('run', left);
  const after = await bank.get('run', right);
  if (pairReport.safeParse(before).success || pairReport.safeParse(after).success)
    return comparePairs(before, after);
  const a = report.parse(before);
  const b = report.parse(after);
  if (a.live !== b.live) throw new Error('Dry and live experiments are not comparable');
  return {
    baseline: { id: left, core: a.core, elapsedMs: a.elapsedMs },
    candidate: { id: right, core: b.core, elapsedMs: b.elapsedMs },
    ...compare(a.rows, b.rows, a.live),
  };
}
export async function experiment(bank: Bank, queue: Job[], parallel: number, live: boolean) {
  const { cases, summary } = await inventory(bank, queue);
  const root = await disk.mkdtemp(path.join(tmpdir(), 'bench-'));
  const cancel = new AbortController();
  const stop = () => {
    cancel.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const saved = await captureCoreSnapshot(path.join(root, 'core'));
    const { root: checkout, ...core } = saved;
    if ([...cases.values()].some((item) => item.source.start))
      await buildCoreSnapshot(
        saved,
        cancel.signal,
        live && [...cases.values()].some((item) => item.source.start?.execution.harness === 'codex')
          ? ['codex']
          : [],
      );
    const id = `run-${randomUUID()}`;
    const rows: Trial[] = [];
    const started = performance.now();
    const meta = { summary, core, live, parallel };
    await bank.save('run', `${id}-start`, meta);
    await schedule(
      queue,
      parallel,
      checkout,
      cancel.signal,
      async (job, snapshot, signal) => {
        const { selection: s } = job;
        const item = cases.get(s.case);
        if (!item) throw new Error('Missing case');
        const caseDigest = sha256(canonicalJson(item.manifest));
        const selected = selectAttempt(item.manifest.attempts, s.record, s.attempt);
        const base = { caseDigest, cost: null, tokens: null };
        if (
          live &&
          (item.manifest.instance !== 'development' ||
            !item.source.start ||
            item.source.start.gaps.length > 0 ||
            !['claude_code', 'codex'].includes(item.source.start.execution.harness) ||
            process.platform !== 'darwin')
        )
          return {
            ...base,
            status: 'blocked',
            fidelity: 'unavailable',
            evidence: {
              gaps: [
                ...selected.gaps,
                item.source.start
                  ? 'Requires a complete macOS subscription start'
                  : 'Missing executor start image',
              ],
            },
          };
        const evidence = await prepare(item, s.record, s.attempt);
        signal.throwIfAborted();
        const resolved = item.source.start
          ? await pairedRequests(root, snapshot, item, signal)
          : null;
        if (live && resolved && item.source.start) {
          const { liveTrial } = await import('./runner.js');
          const result = await liveTrial(
            root,
            snapshot,
            item.source.start,
            signal,
            resolved.requests,
          );
          const { verified, ...metrics } = evaluateTrial(
            result,
            resolvedAssignment(item.source.start),
          );
          return {
            caseDigest,
            ...metrics,
            status: signal.aborted ? 'cancelled' : metrics.status,
            fidelity: 'reconstructed',
            evidence: {
              ...evidence,
              modelCalls: result.drives.length,
              resolved,
              result,
              verified,
            },
          };
        }
        return {
          ...base,
          status: 'prepared',
          fidelity: 'reconstructed',
          evidence: { ...evidence, resolved },
        };
      },
      async (row) => {
        await bank.save('run', `${id}-trial-${randomUUID().slice(0, 12)}`, row);
        rows.push(row);
      },
    );
    const body = {
      ...meta,
      elapsedMs: performance.now() - started,
      interrupted: cancel.signal.aborted,
      rows,
    };
    const published = await bank.save('run', id, body);
    if (body.interrupted || rows.some((r) => r.status === 'blocked' || r.status === 'failed'))
      process.exitCode = 1;
    return { id: published.ref, ...body };
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await disk.rm(root, { recursive: true, force: true });
  }
}

async function pairedRequests(root: string, snapshot: string, item: Saved, signal: AbortSignal) {
  if (!item.source.start) throw new Error('Missing historical state');
  const { dryPair } = await import('./runner.js');
  const current = await dryPair(root, snapshot, item.source.start, signal);
  const original = item.source.start.boundary;
  if (original?.length !== 1 || current.requests.length !== 1) return current;
  const request = new Map(Object.entries(current.requests[0] ?? {}));
  const changes = Object.entries(original[0]?.fingerprint ?? {})
    .filter(([name, hash]) => request.get(name) !== hash)
    .map(([name]) => name);
  return { ...current, changedSinceCapture: changes };
}
export async function inspectPreparation(item: Saved, record: string, attempt: number) {
  const evidence = await prepare(item, record, attempt);
  if (!item.source.start) return evidence;
  const root = await disk.mkdtemp(path.join(tmpdir(), 'bench-'));
  try {
    const snapshot = await captureCoreSnapshot(path.join(root, 'core'));
    await buildCoreSnapshot(snapshot);
    const resolved = await pairedRequests(root, snapshot.root, item, new AbortController().signal);
    return { ...evidence, resolved, core: snapshot.digest };
  } finally {
    await disk.rm(root, { recursive: true, force: true });
  }
}
