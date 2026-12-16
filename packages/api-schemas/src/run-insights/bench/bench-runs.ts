// Bench runs (_plans/post-deploy-bench.md, Phase 3; Notes, "Bench run API contract"): one suite of
// the bench on the stack that serves the api, started by rogo-admin after a develop deploy, by a
// person from MCP, or by the CLI. `/api/dev/bench/runs` serves them (never on production), and the
// `bench_*` tools of the ops toolset read and act through the same runner. The contract is shared
// with rogo-admin's post-deploy service: change both or neither.

import { z } from 'zod';

export const BENCH_RUN_STATUS_VALUES = [
  'queued',
  'running',
  'done',
  'cancelled',
  'superseded',
  'error',
] as const;
export const benchRunStatusSchema = z.enum(BENCH_RUN_STATUS_VALUES);

export const BENCH_RUN_VERDICT_VALUES = ['green', 'red', 'skipped', 'error'] as const;
export const benchRunVerdictSchema = z.enum(BENCH_RUN_VERDICT_VALUES);

// A label and a profile become CLI arguments and a report's heading: plain words only.
const word = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'letters, digits, ".", "_" or "-", at most 64');

export const benchDigestsSchema = z.object({
  api: z.string().trim().min(1).max(200).optional(),
  web: z.string().trim().min(1).max(200).optional(),
  worker: z.string().trim().min(1).max(200).optional(),
});

// `POST /api/dev/bench/runs`: a repeat with the same `idempotencyKey` answers the first run.
export const benchStartBodySchema = z.object({
  suite: z.literal('design'),
  idempotencyKey: z.string().trim().min(1).max(200),
  buildId: z.string().trim().min(1).max(200).optional(),
  sha: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{7,40}$/, 'a git SHA')
    .optional(),
  digests: benchDigestsSchema.optional(),
  profile: word.optional(),
  label: word.optional(),
  requiredBy: z.enum(['admin', 'mcp', 'cli']).optional(),
});
export type BenchStartBody = z.infer<typeof benchStartBodySchema>;

export const benchListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(20),
  status: benchRunStatusSchema.optional(),
});

export const benchCancelBodySchema = z.object({
  reason: z.enum(['superseded', 'cancelled']).default('cancelled'),
});

export const benchRunSchema = z.object({
  id: z.string(),
  stack: z.string(),
  sha: z.string().nullable(),
  buildId: z.string().nullable(),
  suite: z.string(),
  profile: z.string().nullable(),
  label: z.string().nullable(),
  status: benchRunStatusSchema,
  verdict: benchRunVerdictSchema.nullable(),
  decidedBy: z.string().nullable(),
  reason: z.string().nullable(),
  crIds: z.array(z.string()),
  intakeIds: z.array(z.string()),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type BenchRunWire = z.infer<typeof benchRunSchema>;

export const benchReportResultSchema = z.object({
  json: z.record(z.string(), z.unknown()).nullable(),
  markdown: z.string().nullable(),
});

// ── the ops toolset's bench tools ──

const runId = z.string().trim().min(1).max(64);

export const benchStartInputSchema = benchStartBodySchema
  .omit({ requiredBy: true, idempotencyKey: true })
  .extend({
    // A repeat with the same key answers the first run; a fresh key when none is given.
    idempotencyKey: z.string().trim().min(1).max(200).optional(),
  });
export const benchStatusInputSchema = z.object({
  // One run; without it the newest runs.
  runId: runId.optional(),
  limit: z.number().int().min(1).max(50).optional(),
  status: benchRunStatusSchema.optional(),
});
export const benchReportInputSchema = z.object({ runId });
export const benchCompareInputSchema = z.object({
  // The earlier run and the later one, by run id.
  baseline: runId,
  candidate: runId,
  // Compare across model profiles; refused without it when they differ.
  acrossModels: z.boolean().optional(),
});
export const benchCancelInputSchema = z.object({
  runId,
  reason: z.enum(['superseded', 'cancelled']).optional(),
});
