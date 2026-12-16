// Governance's `decisions` tool (model-step-tools 5.5): the decision store as the change request
// sees it — the accepted decisions, one in full with its supersedes chain, the ones relevant by
// area — in place of a model reading `_rogo/decisions/`. Presentation only: one call into
// `decision-read.ts`, paged within the run's result ceiling.

import { z } from 'zod';

import { pagedResult } from '../../../agent-execution/core/ports/session-tool-pager.js';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { runTool } from '../../../agent-execution/core/run-tools/RunTools.port.js';
import {
  DECISION_QUESTIONS,
  DecisionReadRefused,
  type DecisionsQuery,
  type RunDecisions,
  readDecisions,
} from '../../core/design-decision-driven-governance/decision-read.js';
import type { GovernanceRunFacts } from '../../core/run-tools/run-facts.js';

async function answered(decisions: RunDecisions, query: DecisionsQuery): Promise<unknown> {
  try {
    return await readDecisions(decisions, query);
  } catch (error) {
    if (error instanceof DecisionReadRefused) throw new ToolCallRefusedError(error.message);
    throw error;
  }
}

export const decisionsTool = runTool<GovernanceRunFacts>()({
  name: 'decisions',
  description:
    'The design decisions this change request is held to. `question`: accepted (every accepted ' +
    'decision, its line and areas), read (`id`: its full text — context, decision, ' +
    'consequences — and what it replaced or was replaced by), relevant (the store’s own ranking ' +
    'by the change request’s areas, or `areas`, and `keywords`).',
  inputShape: {
    question: z.enum(DECISION_QUESTIONS),
    id: z.string().min(1).max(200).optional(),
    areas: z.array(z.string().min(1).max(64)).min(1).max(20).optional(),
    keywords: z.array(z.string().min(1).max(40)).min(1).max(20).optional(),
    page: z
      .string()
      .max(20)
      .optional()
      .describe('Only to read on: the `next` an earlier answer to the same input returned.'),
  },
  needs: ['decisions', 'responseLimit'],
  bind: (facts) => async (input) =>
    pagedResult(
      await answered(facts.decisions, input as unknown as DecisionsQuery),
      facts.responseLimit,
      typeof input['page'] === 'string' ? input['page'] : null,
    ),
});
