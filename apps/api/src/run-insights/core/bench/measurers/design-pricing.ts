// How much of a design run's cost is known (post-deploy-bench 2.1): the design steps whose cost is
// unpriced (`cost.usd` null). `design.timing` sums
// them as zero, unchanged; a cost rule reads this and never passes on unknown pricing.

import type { Measurer } from '../framework/ports.js';
import { designRows } from './design-steps.js';

export const designPricingMeasurer: Measurer<{ unpricedSteps: number }> = {
  id: 'design.pricing',
  fields: ['unpricedSteps'],
  measure({ timing }) {
    // `cost` null: the step filed no session and ran no agent here — nothing to price. `cost.usd`
    // null: a session of it is unpriced, and the sum is never partial (timing-report.ts).
    const unpriced = designRows(timing.rows).filter((row) => row.cost?.usd === null);
    return { unpricedSteps: unpriced.length };
  },
};
