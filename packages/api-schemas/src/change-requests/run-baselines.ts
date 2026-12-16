// `GET /api/run-baselines?since=` (_plans/activity-view-rework/implementation-plan.md, 5.1): what a
// workflow step usually costs, takes and how many rounds it runs, per run that ran it, and the
// average run, over the runs started since `since` (default: the last 30 days) that have ended or
// whose change request completed. A person's read; the api keeps each `since`'s answer 10 minutes.

import { z } from 'zod';

export const runBaselinesQuerySchema = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
});
export type RunBaselinesQuery = z.infer<typeof runBaselinesQuerySchema>;

// `cr` — a change-request step, by its step id; `phase` — a phase's step by its step id, whichever
// phase (phase 1's and phase 2's developer are one row; the final review's developer is a `cr` one).
export const runBaselineScopeSchema = z.enum(['cr', 'phase']);
export type RunBaselineScope = z.infer<typeof runBaselineScopeSchema>;

export const stepBaselineWireSchema = z.object({
  scope: runBaselineScopeSchema,
  stepKey: z.string(),
  // The runs that ran the step; cost and rounds are divided by it.
  runs: z.number().int(),
  // The priced records' cost per run (its nested steps' records included), charged and estimated
  // together.
  avgCostUsd: z.number(),
  // Its charged part per run (÷ runs), and its estimated part — API-equivalent at list price —
  // per run whose step had no unpriced record (÷ estimatedRuns; 0 when there is none). A usual
  // is compared like with like: charged with avgChargedUsd, estimated with avgEstimatedUsd.
  avgChargedUsd: z.number(),
  avgEstimatedUsd: z.number(),
  estimatedRuns: z.number().int(),
  // Records whose cost is unpriced, across the runs; they add nothing to `avgCostUsd`.
  unpricedRecords: z.number().int(),
  // First record's start → last record's end per run, over `timedRuns`; null when none is timed.
  avgWallMs: z.number().nullable(),
  timedRuns: z.number().int(),
  avgRounds: z.number(),
});
export type StepBaselineWire = z.infer<typeof stepBaselineWireSchema>;

export const averageRunWireSchema = z.object({
  costUsd: z.number(),
  // As the step's: charged ÷ runs, estimated ÷ estimatedRuns (runs with no unpriced record).
  chargedUsd: z.number(),
  estimatedUsd: z.number(),
  estimatedRuns: z.number().int(),
  unpricedRecords: z.number().int(),
  wallMs: z.number().nullable(),
  timedRuns: z.number().int(),
});
export type AverageRunWire = z.infer<typeof averageRunWireSchema>;

export const runBaselinesWireSchema = z.object({
  // The window counted: `since` (or 30 days back) → when it was counted.
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  runs: z.number().int(),
  // Null when the window holds no run.
  averageRun: averageRunWireSchema.nullable(),
  steps: z.array(stepBaselineWireSchema),
});
export type RunBaselinesWire = z.infer<typeof runBaselinesWireSchema>;

export const runBaselinesResponseSchema = z.object({ data: runBaselinesWireSchema });
export type RunBaselinesResponse = z.infer<typeof runBaselinesResponseSchema>;
