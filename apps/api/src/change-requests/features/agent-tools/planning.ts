// The planner's doneMeans tools (model-step-tools 8.2): `classify_done_means` and `performer_of`
// ask the one rule the plan gate refuses by (`classifyDoneMeans`, `release-plan/done-means.ts`) —
// who can make an entry true, and why when it is not the developer. Presentation only.

import { z } from 'zod';

import {
  classifyDoneMeans,
  classifyDoneMeansEntries,
  DONE_MEANS_REASON_TEXT,
  type DoneMeansClass,
} from '../../core/activities/release-plan/done-means.js';
import { crRunTool } from '../../core/run-tools/run-facts.js';

const ENTRY = z.string().min(1).max(600);

function explained(entry: DoneMeansClass) {
  return {
    ...entry,
    reasons: entry.reasons.map((reason) => ({
      ...reason,
      says: DONE_MEANS_REASON_TEXT[reason.reason],
    })),
  };
}

export const classifyDoneMeansTool = crRunTool({
  name: 'classify_done_means',
  description:
    "Each doneMeans entry as the plan gate will judge it: `developer` when the developer's " +
    'sandbox can make it true, else `outside_developer` with why — a check Rogo runs, a ' +
    "required verification script, a git operation, Rogo's own records, or work outside the " +
    'sandbox. Ask before you submit; the gate refuses an outside entry.',
  inputShape: { entries: z.array(ENTRY).min(1).max(100) },
  needs: ['doneMeansFacts'],
  bind: (facts) => async (input) => {
    const known = await facts.doneMeansFacts();
    return {
      entries: classifyDoneMeansEntries(input['entries'] as string[], known).map((entry) =>
        explained(entry),
      ),
    };
  },
});

export const performerOfTool = crRunTool({
  name: 'performer_of',
  description:
    'Who can make one doneMeans entry true — the developer, or outside it — and why, as the ' +
    'plan gate decides.',
  inputShape: { entry: ENTRY },
  needs: ['doneMeansFacts'],
  bind: (facts) => async (input) =>
    explained(classifyDoneMeans(String(input['entry']), await facts.doneMeansFacts())),
});
