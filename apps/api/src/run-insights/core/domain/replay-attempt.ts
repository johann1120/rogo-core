import { z } from 'zod';
export const oid = z.string().regex(/^[0-9a-f]{40}$/);
const facts = z.record(z.string(), z.unknown());
export const attemptSchema = z
  .object({
    id: z.uuid(),
    attempt: z.int().positive(),
    run: z.uuid().nullable(),
    runNumber: z.int().nullable(),
    phase: z.uuid().nullable(),
    step: z.string(),
    stepKey: z.string().nullable(),
    cycle: z.int().nullable(),
    seat: z.string().nullable(),
    head: oid.nullable(),
    delivered: oid.nullable(),
    input: facts.nullable(),
    output: facts.nullable(),
    trigger: facts.nullable(),
    agent: z.uuid().nullable(),
    deployment: z.string().nullable(),
    caps: z.unknown(),
    documents: z.unknown(),
    started: z.string().nullable(),
    ended: z.string().nullable(),
    status: z.string(),
    sessions: z.array(facts).nullable(),
  })
  .strict();
export const scopeSchema = z.object({
  customer: z.uuid(),
  repository: z.uuid(),
  cr: z.uuid(),
  number: z.int().positive(),
});
export type Attempt = z.infer<typeof attemptSchema>;
