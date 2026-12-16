// What a `cr:test` run says last (split out of `cr-test.ts`, post-deploy-bench B.1 and 2.2): the
// verdict a run ended early on purpose prints — after it cancelled its own CR — and the typed cause
// a FAIL carries, read off the failed records' `failureClass`, never off their error text.
//
// Verdict: the last thing printed is one JSON block, `{ verdict, … }`:
//   CAPTURED (exit 0)  `--until`: the boundary's seed was written or kept; the CR cancelled
//   STOPPED  (exit 0)  `--stop-after`: the run waited at its stop point; the CR cancelled
//   PASS     (exit 0)  the asserts held
//   FAIL     (exit 1)  anything else; `reason`, and `cause` / `step` when the failure is typed

import type { FailureClass } from '@rogo/api-schemas';
import type { BenchFailureCause } from '../../src/run-insights/core/bench/framework/domain.js';
import {
  benchCauseOf,
  dominantCause,
} from '../../src/run-insights/core/bench/framework/failure.js';
import { EXIT } from './args.js';

interface FailedRecord {
  activityType: string;
  status: string;
  failureClass?: FailureClass | null;
}

/**
 * The typed cause of a CR that blocked: its failed records' classes, the dominant one; a gate that
 * ran out of cycles with no failed record is the change's (`regression`). Undefined when a failed
 * record carries no class (an api from before it): the bench reads that as unclassified.
 */
export function blockedCauseOf(
  records: readonly FailedRecord[],
  gateExhausted: boolean,
): { cause: BenchFailureCause; step?: string } | undefined {
  const failed = records.filter((record) => record.status === 'failed');
  if (failed.length === 0) return gateExhausted ? { cause: 'regression' } : undefined;
  const typed = failed.flatMap((record) =>
    record.failureClass == null
      ? []
      : [{ cause: benchCauseOf(record.failureClass), step: record.activityType }],
  );
  if (typed.length < failed.length) return undefined;
  const cause = dominantCause(typed.map((t) => t.cause));
  const first = typed.find((t) => t.cause === cause);
  return cause === null ? undefined : { cause, ...(first && { step: first.step }) };
}

export interface EarlyEnd {
  kind: 'until' | 'stop';
  scenario: string;
  crNumber: number;
  crId: string;
  // `--until`: the boundary, and where its seed went.
  until?: string;
  seeds?: { written: string[]; kept: string[]; rejected: string[] };
  seedName?: string;
  stopAfter?: string;
  seededFrom?: { seed: string; class: string; drift: string[] };
  benchRun?: string;
}

/**
 * A run ended early on purpose (`--until`, `--stop-after`): it cancels its own CR FIRST — nothing
 * past the point it was run to is wanted, and a parked CR would hold its worktree and its slot —
 * then answers the verdict to print and the exit code.
 */
export async function endEarly(
  end: EarlyEnd,
  cancelOwnCr: () => Promise<boolean>,
): Promise<{ payload: Record<string, unknown>; code: number }> {
  const cancelled = await cancelOwnCr();
  const bench = end.benchRun === undefined ? {} : { benchRun: end.benchRun };
  if (end.kind === 'until') {
    const until = end.until ?? '';
    const seeds = end.seeds ?? { written: [], kept: [], rejected: [] };
    const written = seeds.written.includes(until) || seeds.kept.includes(until);
    const refused = seeds.rejected.includes(until);
    const failure = written
      ? {}
      : {
          reason: `the seed ${end.seedName ?? '?'}@${until} was not written`,
          // The seed judge refused it (SEED_REJECTED), or it never became capturable.
          cause: refused ? 'seed_refused' : 'infrastructure',
          step: until,
        };
    return {
      payload: {
        verdict: written ? 'CAPTURED' : 'FAIL',
        ...failure,
        scenario: end.scenario,
        crNumber: end.crNumber,
        crId: end.crId,
        cancelled,
        seeds,
        ...bench,
      },
      code: written ? EXIT.pass : EXIT.fail,
    };
  }
  return {
    payload: {
      verdict: 'STOPPED',
      scenario: end.scenario,
      crNumber: end.crNumber,
      crId: end.crId,
      stopAfter: end.stopAfter,
      cancelled,
      ...(end.seededFrom !== undefined && { seededFrom: end.seededFrom }),
      ...bench,
    },
    code: EXIT.pass,
  };
}
