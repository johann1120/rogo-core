// Rule 12: anything else open is moving.

import { type RuleFacts, type RuleOutcome, stepSince } from './rule.js';

export const moving = (facts: RuleFacts): RuleOutcome => ({
  state: 'moving',
  attention: null,
  since: stepSince(facts),
});
