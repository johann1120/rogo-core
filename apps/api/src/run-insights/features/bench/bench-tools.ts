// The bench tools of the ops toolset (_plans/post-deploy-bench.md 3.3): `bench_start`,
// `bench_status`, `bench_report`, `bench_compare`, `bench_cancel` — the run API
// (`/api/dev/bench/runs`) for a person in their own editor (`rogo-local`, `rogo-develop`) and for an
// operations System, through the same runner. Where no runner is registered (production, which
// serves no bench) every one answers NOT_FOUND.
//
// A run's `decidedBy` names a budget rule or a cause, not a person: the tools answer it as
// `verdictRule`, so the model redaction (`PERSON_KEYS`) does not take it for one.

import { randomUUID } from 'node:crypto';
import type {
  benchCancelInputSchema,
  benchCompareInputSchema,
  benchReportInputSchema,
  benchStartInputSchema,
  benchStatusInputSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { BenchReport } from '../../core/bench/framework/domain.js';
import type { BenchRun } from '../../core/bench/framework/ports.js';
import { renderDesignComparison } from '../../core/bench/registry.js';
import { type BenchRuns, findBenchRuns } from '../../core/bench/runs/bench-runs.js';

const notFound = (what: string): HttpError =>
  new HttpError(404, 'NOT_FOUND', what, undefined, { retriable: false });

function runs(): BenchRuns {
  const found = findBenchRuns();
  if (found === null) throw notFound('no bench on this stack (production serves none)');
  return found;
}

export type BenchToolRun = Omit<BenchRun, 'decidedBy'> & { verdictRule: string | null };

export function toolRunOf(run: BenchRun): BenchToolRun {
  const { decidedBy, ...rest } = run;
  return { ...rest, verdictRule: decidedBy };
}

export async function benchStart(
  _caller: unknown,
  args: z.infer<typeof benchStartInputSchema>,
): Promise<{ run: BenchToolRun; created: boolean }> {
  const { idempotencyKey, ...rest } = args;
  const { run, created } = await runs().start({
    ...rest,
    idempotencyKey: idempotencyKey ?? `mcp-${randomUUID()}`,
    requiredBy: 'mcp',
  });
  return { run: toolRunOf(run), created };
}

export async function benchStatus(
  _caller: unknown,
  args: z.infer<typeof benchStatusInputSchema>,
): Promise<{ run: BenchToolRun } | { runs: BenchToolRun[] }> {
  if (args.runId !== undefined) {
    const run = await runs().get(args.runId);
    if (run === null) throw notFound(`no bench run ${args.runId}`);
    return { run: toolRunOf(run) };
  }
  const listed = await runs().list({
    limit: args.limit ?? 10,
    ...(args.status !== undefined && { status: args.status }),
  });
  return { runs: listed.map((run) => toolRunOf(run)) };
}

export async function benchReport(
  _caller: unknown,
  args: z.infer<typeof benchReportInputSchema>,
): Promise<{ json: object | null; markdown: string | null }> {
  const report = await runs().report(args.runId);
  if (report === null) throw notFound(`no bench run ${args.runId}`);
  return report;
}

export async function benchCompare(
  _caller: unknown,
  args: z.infer<typeof benchCompareInputSchema>,
): Promise<{ markdown: string }> {
  const runner = runs();
  const read = async (runId: string): Promise<BenchReport> => {
    const report = await runner.report(runId);
    if (report === null) throw notFound(`no bench run ${runId}`);
    if (report.json === null) throw notFound(`bench run ${runId} has no report yet`);
    return report.json as BenchReport;
  };
  const [baseline, candidate] = await Promise.all([read(args.baseline), read(args.candidate)]);
  try {
    return {
      markdown: renderDesignComparison(baseline, candidate, {
        acrossModels: args.acrossModels === true,
      }),
    };
  } catch (error) {
    // Two profiles without `acrossModels`: refused, as `--compare` refuses it.
    throw new HttpError(400, 'VALIDATION_FAILED', errorMessage(error), undefined, {
      retriable: false,
    });
  }
}

export async function benchCancel(
  _caller: unknown,
  args: z.infer<typeof benchCancelInputSchema>,
): Promise<{ run: BenchToolRun }> {
  const run = await runs().cancel(args.runId, args.reason ?? 'cancelled');
  if (run === null) throw notFound(`no bench run ${args.runId}`);
  return { run: toolRunOf(run) };
}

export const BENCH_TOOL_DESCRIPTIONS = {
  bench_start:
    'Start the design bench on this stack (suite `design`): real models at every design step, so it costs subscription usage. One run per stack at a time — a second is `queued`, and none starts while a cr:test run is going. The same `idempotencyKey` answers the first run. Answers the run; follow it with `bench_status`. Not served on production.',
  bench_status:
    'One bench run by `runId` (status queued | running | done | cancelled | superseded | error, verdict green | red | skipped | error, the rule that decided it, the CRs and intakes it made), or the newest runs.',
  bench_report:
    "A bench run's report: its JSON (numbers per CR and scenario, the verdict and every rule's outcome) and its Markdown; each null until written.",
  bench_compare:
    'Two bench runs side by side (`baseline`, `candidate`), as `pnpm design:bench -- --compare` prints them. Refused across model profiles unless `acrossModels`.',
  bench_cancel:
    'Cancel a bench run: its own processes, then exactly the change requests and intakes it made. Idempotent on a finished run.',
} as const;
