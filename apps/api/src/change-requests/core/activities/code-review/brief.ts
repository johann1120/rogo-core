// The code review's brief (`promptBrief`): who reviews this round (the roster), then what the
// developer's delivery says that the reviewer must weigh against the diff and nowhere else shows it:
//
//   - its deviations (design-levels-adoption 7.3, principle 8): the design or plan guidance its code
//     departs from, what it does instead and why. Recorded, never refused — the reviewer judges
//     whether the code still holds what must hold; a deviation alone is never a send-back to design;
//   - what its own submit checks recorded (1.2, 7.2; plan-review-on-the-shared-doer-reviewer-base
//     4.1): every check its level declares — the obligation ledger, the central requirement-spec
//     check, the trace check — as its gate computed it (`recorded-checks.ts`), or "not checked"
//     where the delivery saved no result for one.
//
// Each section is left out when there is nothing in it, so a brief with neither reads as it did.
//
// Pure: the prior outputs are data.

import { developerDeviationSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import type { DeveloperDelivery } from '../../doer-reviewer/contract.js';
import { withProducerChecks } from '../../doer-reviewer/recorded-checks.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import { type PriorOutputs, priorPayload } from '../../structured-contract/prior-outputs.js';
import { developerLevel } from '../developer/level.js';
import { renderDeviationList } from '../render.js';

// The producer whose delivery this review judges: its level's doer.
const PRODUCER = developerLevel.doer;

const deviationsSchema = z.array(developerDeviationSchema);

/** The roster, then the developer's deviations and its recorded checks; null when all are empty. */
export function renderCodeReviewBrief(
  roster: string | null,
  priorOutputs: PriorOutputs,
): string | null {
  return withProducerChecks(
    [roster, renderDeviations(priorOutputs), renderUnresolved(priorOutputs)],
    // eslint-disable-next-line security/detect-object-injection -- the declared doer's activity type, into a gatherer-built map
    priorOutputs[PRODUCER],
    LEVEL_REGISTRY.checksOf(developerLevel.id),
  );
}

/** The work the developer says it left open, or null when it names none. */
export function renderUnresolved(priorOutputs: PriorOutputs): string | null {
  const parsed = z
    .array(z.string())
    .safeParse(
      priorPayload<Partial<Pick<DeveloperDelivery['payload'], 'unresolved'>>>(
        priorOutputs,
        PRODUCER,
      ).unresolved,
    );
  if (!parsed.success || parsed.data.length === 0) return null;
  return [
    '## Left open by the developer',
    '',
    'The developer says this phase leaves the following open. Weigh each against the request: a gap the request needs closed is a finding, anything else is a follow-up.',
    '',
    ...parsed.data.map((line) => `- ${line}`),
  ].join('\n');
}

/** The developer's deviations section, or null when it states none (or its record cannot be read). */
export function renderDeviations(priorOutputs: PriorOutputs): string | null {
  // The developer pair's payload (`DeveloperDelivery`), parsed again: a prior output is data.
  const parsed = deviationsSchema.safeParse(
    priorPayload<Partial<Pick<DeveloperDelivery['payload'], 'deviations'>>>(priorOutputs, PRODUCER)
      .deviations,
  );
  if (!parsed.success || parsed.data.length === 0) return null;
  return [
    '## Deviations from the design',
    '',
    'The developer says its code departs from this design or plan guidance, and why. Judge each against the diff: a deviation is allowed — it is never a send-back to the design — but what must hold still holds (every requirement and its spec, every obligation on your list). A deviation that breaks one is a finding on the code.',
    '',
    renderDeviationList(parsed.data),
  ].join('\n');
}
