// What the design steps cost (post-deploy-bench 0.2, from `designNumbersOf`): wall clock (first
// design step started → last finished), cost, tokens and rejected submits, over the design
// activities that ran on this CR (seeded rows excluded).

import type { Measurer } from '../framework/ports.js';
import { designRows } from './design-steps.js';

export interface DesignTiming {
  designWallMs: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  rejectedSubmits: number;
}

export const designTimingMeasurer: Measurer<DesignTiming> = {
  id: 'design.timing',
  fields: ['designWallMs', 'costUsd', 'tokensIn', 'tokensOut', 'rejectedSubmits'],
  measure({ timing }) {
    const rows = designRows(timing.rows);
    const starts = rows.flatMap((row) => (row.startedAt === null ? [] : [row.startedAt.getTime()]));
    const ends = rows.flatMap((row) =>
      row.completedAt === null ? [] : [row.completedAt.getTime()],
    );
    return {
      designWallMs:
        starts.length === 0 || ends.length === 0 ? 0 : Math.max(...ends) - Math.min(...starts),
      // An unpriced step counts as zero here, as it always has; `design.pricing` says how many.
      costUsd: rows.reduce((sum, row) => sum + (row.cost?.usd ?? 0), 0),
      tokensIn: rows.reduce((sum, row) => sum + row.tokensInput, 0),
      tokensOut: rows.reduce((sum, row) => sum + row.tokensOutput, 0),
      rejectedSubmits: rows.reduce((sum, row) => sum + row.rejected, 0),
    };
  },
};
