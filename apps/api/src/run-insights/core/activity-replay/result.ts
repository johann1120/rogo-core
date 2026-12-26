import { EFFORT_RUNGS } from '@rogo/api-schemas';
import { z } from 'zod';
import { effortForRun } from '../../../agent-execution/core/domain/run-effort.js';
import type { AttemptStartEvidence } from './attempt-start.js';
export const executorReport = z.object({
  requests: z.array(z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/))).min(1),
  routing: z
    .array(
      z.object({
        model: z.string(),
        effort: z.string().optional(),
        auth: z.string(),
        worktree: z.boolean(),
        continuation: z.boolean(),
      }),
    )
    .optional(),
  documents: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
  responses: z.array(z.unknown()).max(1),
  changes: z
    .object({ before: z.string(), after: z.string(), digest: z.string(), patch: z.string() })
    .optional(),
  commands: z
    .array(
      z.object({
        digest: z.string(),
        outputDigest: z.string(),
        exitCode: z.number(),
        timedOut: z.boolean(),
      }),
    )
    .optional(),
  checks: z.array(z.unknown()).optional(),
  network: z.record(z.string(), z.number()).optional(),
  drives: z.array(
    z.object({
      startedAt: z.number().optional(),
      finishedAt: z.number().optional(),
      harness: z.string(),
      model: z.string(),
      effort: z.string().optional(),
      answered: z.string().optional(),
      turns: z.number().optional(),
      usage: z.looseObject({ totalTokens: z.number() }).optional(),
      cost: z.number().nullish(),
      stop: z.string().optional(),
      errorClass: z.string().optional(),
      error: z.string().optional(),
    }),
  ),
  status: z.string(),
  output: z.unknown().optional(),
  artifacts: z.unknown().optional(),
  error: z.unknown().optional(),
  actual: z.string().nullish(),
  harness: z.string().nullish(),
  tokens: z.number().nullable(),
  cost: z.number().nullable(),
});
export function evaluateTrial(
  report: z.infer<typeof executorReport>,
  assignment: Record<string, unknown>,
) {
  const drive = report.drives.at(-1);
  const verified =
    report.drives.length === 1 &&
    report.responses.length === 1 &&
    !!drive?.answered &&
    drive.harness === assignment['harness'] &&
    drive.model === assignment['model'] &&
    drive.answered === assignment['model'] &&
    drive.effort === (assignment['effort'] ?? undefined) &&
    (!report.actual || report.actual === drive.answered) &&
    (!report.harness || report.harness === drive.harness);
  const status = report.status === 'success' && verified ? 'completed' : 'failed';
  return {
    verified,
    status,
    cost: report.cost ?? drive?.cost ?? null,
    tokens: report.tokens ?? drive?.usage?.totalTokens ?? null,
  } as const;
}

export function observedRequestModel(
  requests?: readonly { model: string | null; answeredModel?: string | null }[],
) {
  if (!requests) return;
  const first = requests.at(0);
  const model = first?.answeredModel ?? first?.model;
  return model && requests.every((r) => (r.answeredModel ?? r.model) === model) ? model : undefined;
}

export function resolvedAssignment(start: Pick<AttemptStartEvidence, 'execution'>) {
  const configured = z
    .enum(EFFORT_RUNGS)
    .nullable()
    .parse(start.execution['effort'] ?? null);
  return { ...start.execution, effort: effortForRun(configured) };
}
