// Rule 1: running work held by an outage — no worker polls the queue, or
// Temporal cannot be reached. Not stuck: it goes on by itself when the outage
// ends, and the outage is said once, above the line (decision 7).

import { isRunning, type Rule, stepSince } from './rule.js';

export const outage: Rule = (facts) =>
  facts.holdingCheck !== null && isRunning(facts.cr.status)
    ? { state: 'held', attention: null, since: stepSince(facts) }
    : null;
