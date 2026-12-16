// `submit_refutation` — the L3 killer stage (review-levels Phase 6).
//
// At L3 a reviewer's findings are not promoted because a reviewer produced
// them. Each one goes to a different agent, given the finding and the code
// but NOT the reviewer's reasoning, whose job is to KILL it. Only survivors
// reach the producer.
//
// Why this exists at all: raising reasoning effort without a killer stage
// just moves the operating point down the precision axis — more candidates,
// more of them wrong. The ablation is unambiguous: removing the stage spikes
// false positives. So L3 is the only level that raises effort, and it is the
// only level with a filter able to absorb what that produces.
//
// The asymmetry is the point. A refuter that were shown the reviewer's
// argument would be agreeing with an argument; shown only the claim and the
// code, it is checking a claim.

import { z } from 'zod';

import { facts, factsLength, legacyFactsInRows } from '../../shared/common.js';

export const refutationOutcomeSchema = z.enum([
  // The finding does not hold: the refuter showed why, from the code.
  'refuted',
  // The refuter tried and could not kill it. The finding is promoted.
  'survives',
  // The finding cannot be evaluated as stated — it names no checkable claim.
  // Treated as refuted for promotion: an unevaluable finding cannot be acted
  // on either, and passing it through would spend a producer cycle on it.
  'unevaluable',
]);
export type RefutationOutcome = z.infer<typeof refutationOutcomeSchema>;

// The submit gate caps each verdict's `reason` TOTAL at the per-entry ceiling,
// so a list never buys more room than the string it replaced had. Declared
// before the schema so the field's description states the total
// (pipeline-efficiency #1c).
export const SUBMIT_REFUTATION_GATE_CAPS = { reason: 2000 } as const;

export const refutationVerdictSchema = z.object({
  // The candidate finding's id, as the review that raised it numbered it.
  findingId: z.string().min(1).max(40),
  outcome: refutationOutcomeSchema,
  // Why. On `refuted` this is the counter-evidence — what the code actually
  // does — and it is the part a person reads when they disagree with the
  // machine. A string until 2026-09-25; `storedRefutationSchema` still reads
  // one.
  reason: facts({
    entry: SUBMIT_REFUTATION_GATE_CAPS.reason,
    total: SUBMIT_REFUTATION_GATE_CAPS.reason,
    describe:
      'Why, one fact per entry. On refuted: what the code actually does, the ' +
      'counter-evidence. On survives: what you tried that failed to kill it.',
  }),
  // Where the refuter looked. Required on a kill: refuting a cited finding
  // with an uncited assertion would just move the citation problem.
  file: z.string().min(1).max(300).optional(),
  line: z.number().int().min(1).optional(),
});
export type RefutationVerdict = z.infer<typeof refutationVerdictSchema>;

export const submitRefutationSchema = z.object({
  verdicts: z.array(refutationVerdictSchema).default([]),
});
export type SubmitRefutationInput = z.infer<typeof submitRefutationSchema>;

export const submitRefutationGateSchema = submitRefutationSchema.superRefine((v, ctx) => {
  v.verdicts.forEach((verdict, index) => {
    const total = factsLength(verdict.reason);
    if (total > SUBMIT_REFUTATION_GATE_CAPS.reason) {
      ctx.addIssue({
        code: 'custom',
        path: ['verdicts', index, 'reason'],
        message: `reason is ${String(total)} characters across its entries; the cap is ${String(SUBMIT_REFUTATION_GATE_CAPS.reason)}`,
      });
    }
  });
});

// A refutation as STORED: one written before `reason` became a list still
// parses, as a one-entry list. Readers of records use this; the submit tool
// keeps the list-only schema. Held to the gate's caps,
// which are the stored ceilings: a string within its old cap is one entry
// within the new total.
export const storedRefutationSchema = z.preprocess(
  (raw) => legacyFactsInRows(raw, 'verdicts', ['reason']),
  submitRefutationGateSchema,
);

// Only `survives` is promoted. Spelled out as a function so the workflow, the
// renderer and the gate all agree about what "survivor" means.
export function survivesRefutation(outcome: RefutationOutcome): boolean {
  return outcome === 'survives';
}

// The ids the refutation promoted, in the order they were judged.
export function survivingFindingIds(payload: SubmitRefutationInput): string[] {
  return payload.verdicts.filter((v) => survivesRefutation(v.outcome)).map((v) => v.findingId);
}
