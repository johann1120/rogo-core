import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { decideKnownFact, knownFactsOf, retireKnownFact } from './known-facts.routes.js';

export const KNOWN_FACT_TOOLS = {
  known_facts_list: {
    effect: 'read',
    description:
      'The facts proposed from a change request’s refuted claims, and those its runs flagged for retirement, in every status, with ids.',
    run: async (_by, { changeRequestId }) => ({ facts: await knownFactsOf(changeRequestId) }),
  },
  known_fact_decide: {
    effect: 'act',
    description:
      'Accept or decline a proposed fact (`knownFactId`), its `statement` and `functionalArea` corrected or as proposed. An accepted one is given to later change requests in that area.',
    run: (by, { knownFactId, ...decision }) =>
      decideKnownFact(knownFactId, { kind: 'person', userId: by.sub }, decision),
  },
  known_fact_retire: {
    effect: 'act',
    description: 'Retire a fact a run flagged as no longer true, or keep it (`decision`).',
    run: (by, { knownFactId, ...decision }) =>
      retireKnownFact(knownFactId, { kind: 'person', userId: by.sub }, decision),
  },
} as const satisfies Partial<EditorTools>;
