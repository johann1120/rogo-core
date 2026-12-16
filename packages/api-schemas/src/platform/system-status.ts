import { z } from 'zod';

// "Can this system process work?" — the one status, computed from named
// preconditions (`_plans/system-processing-status.md`).
//
//   operational — every check passes; work flows
//   degraded    — something is wrong, nothing blocking; work still flows
//   down        — a blocking check failed; NEW work is refused, in-flight work
//                 is never halted, and the pages that fix it stay open
export const systemStatusSchema = z.enum(['operational', 'degraded', 'down']);
export type SystemStatus = z.infer<typeof systemStatusSchema>;

// Where the operator goes to correct a failure — a relative web path, because
// the shell's banner renders it as a link and nothing else resolves it.
export const readinessFixSchema = z.object({
  label: z.string(),
  href: z.string(),
});
export type ReadinessFix = z.infer<typeof readinessFixSchema>;

export const readinessCheckResultSchema = z.object({
  // Stable, so the UI, the logs and a refusal body agree on the same name.
  id: z.string(),
  title: z.string(),
  // Does failing this make the system `down`, or only `degraded`?
  blocking: z.boolean(),
  passed: z.boolean(),
  // What is actually wrong, naming the rows or services. Absent when it passed,
  // unless the check lists what it saw either way (`providers`).
  detail: z.string().optional(),
  fix: readinessFixSchema.optional(),
  latencyMs: z.number(),
});
export type ReadinessCheckResult = z.infer<typeof readinessCheckResultSchema>;

export const systemStatusReportSchema = z.object({
  status: systemStatusSchema,
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.array(readinessCheckResultSchema),
});
export type SystemStatusReport = z.infer<typeof systemStatusReportSchema>;
