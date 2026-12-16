// What Rogo fills in a design review's verdict instead of the model (model-step-tools 2.1): the
// revision it reviews. The workflow tells the gate the producer cycle the reviewer was shown
// (`readRevision`, the gate context's `revisionId`); a headless reviewer that had to echo it back
// guessed stale in 5 of 6 review refusals in the evidence. So the field leaves the headless submit
// tool's input schema, and `normalise` stamps it on an agent's verdict.
//
// A PERSON's verdict keeps it (the stored schema, the ticket path, a file-mode `result.json`): what
// they send is held to the revision under review by `revisionRule`, unchanged.

import { z } from 'zod';

import type { DesignReviewGateContext } from './gate.js';

const STAMPED = 'revisionId';

/** The verdict schema the model is asked for: the stored one less `revisionId`. */
export function advertisedDesignReviewSchema(schema: z.ZodObject): z.ZodObject {
  return z.object(
    Object.fromEntries(Object.entries(schema.shape).filter(([key]) => key !== STAMPED)),
  );
}

/** An agent's verdict stamped with the revision under review; a person's left as sent. */
export function stampRevision(
  raw: Record<string, unknown>,
  ctx: Pick<DesignReviewGateContext, 'revisionId' | 'submittedBy'>,
): Record<string, unknown> {
  if (ctx.submittedBy === 'person') return raw;
  return { ...raw, [STAMPED]: ctx.revisionId };
}
