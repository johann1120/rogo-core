import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import { refSchema } from '../manifest.js';

export const scenario = z.strictObject({
  case: refSchema,
  record: z.uuid(),
  attempt: z.int().positive(),
});
export type Scenario = z.infer<typeof scenario>;
export const plan = z.strictObject({
  scenarios: z
    .array(refSchema)
    .min(1)
    .refine((rows) => new Set(rows).size === rows.length, 'Duplicate scenario'),
  trials: z.int().positive(),
  parallel: z.int().positive(),
});
export interface Job {
  scenario: string;
  selection: Scenario;
  iteration: number;
}
export const selectionId = (s: Scenario) => sha256(canonicalJson(s));
export function jobs(input: z.infer<typeof plan>, saved: Map<string, Scenario>) {
  const p = plan.parse(input);
  const entries = p.scenarios.map((name) => ({
    scenario: name,
    selection: scenario.parse(saved.get(name)),
  }));
  if (new Set(entries.map((s) => selectionId(s.selection))).size !== entries.length)
    throw new Error('Duplicate selection');
  return Array.from({ length: p.trials }, (_, i) =>
    entries.map((e) => ({ ...e, iteration: i + 1 })),
  ).flat();
}
export const trial = z.object({
  scenario: z.string(),
  selection: scenario,
  iteration: z.int().positive(),
  status: z.enum(['completed', 'failed', 'cancelled', 'blocked', 'prepared']),
  startedAt: z.number().optional(),
  elapsedMs: z.number().nonnegative(),
  tokens: z.number().nonnegative().nullable(),
  cost: z.number().nonnegative().nullable(),
  caseDigest: z.string().nullable(),
  fidelity: z.enum(['matched', 'reconstructed', 'unavailable']),
  evidence: z.unknown(),
});
export type Trial = z.infer<typeof trial>;
type Outcome = Omit<Trial, keyof Job | 'elapsedMs'>;
export async function schedule<T>(
  queue: Job[],
  parallel: number,
  snapshot: T,
  signal: AbortSignal,
  execute: (job: Job, snapshot: T, signal: AbortSignal) => Promise<Outcome>,
  save: (row: Trial) => Promise<void>,
) {
  const cancelled = () => signal.aborted;
  let cursor = 0;
  async function worker() {
    while (!cancelled() && cursor < queue.length) {
      const job = queue.at(cursor++);
      if (!job) return;
      const started = performance.now();
      const startedAt = Date.now();
      let result: Outcome;
      try {
        result = await execute(job, snapshot, signal);
      } catch (error) {
        result = {
          status: signal.aborted ? 'cancelled' : 'failed',
          evidence: { error: errorMessage(error) },
          cost: null,
          tokens: null,
          caseDigest: null,
          fidelity: 'unavailable',
        };
      }
      await save(
        trial.parse({ ...result, ...job, startedAt, elapsedMs: performance.now() - started }),
      );
    }
  }
  const workers = Array.from(
    { length: Math.min(z.int().positive().parse(parallel), queue.length) },
    worker,
  );
  const settled = await Promise.allSettled(workers);
  const failure = settled.find((s) => s.status === 'rejected');
  if (failure) throw failure.reason;
}
