// Governance's `obligations` tool (model-step-tools 5.3): what this run owes, as its gate holds it —
// a doer's obligation list, or the rows a reviewer owes now with each producer's answer, the
// confirms it carries and an `upstreamConformance` skeleton. Presentation only: one call into
// `owed-view.ts`, paged within the run's result ceiling.

import { z } from 'zod';
import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import { obligationsViewOf } from '../../core/obligation-ledger/owed-view.js';
import type { GovernanceRunFacts } from '../../core/run-tools/run-facts.js';

export const obligationsTool = runTool<GovernanceRunFacts>()({
  name: 'obligations',
  description:
    'What you owe, exactly as your submit gate holds it: as a doer, your obligation list (answer ' +
    'each item in its document’s documentConformance row); as a reviewer, every obligation you ' +
    "owe a row for now, with the producer's answer and locator, the confirms you carry from " +
    'earlier rounds (owed no row), and an upstreamConformance skeleton to fill.',
  inputShape: {
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer returned.'),
  },
  needs: ['obligations', 'responseLimit'],
  bind: (facts) => (input) =>
    Promise.resolve(
      pagedResult(
        obligationsViewOf(facts.obligations),
        facts.responseLimit,
        typeof input['page'] === 'string' ? input['page'] : null,
      ),
    ),
});
