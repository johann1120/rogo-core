// A review runs one reviewer (_plans/obligation-list-review-and-scoped-revision.md, 1.4): one
// reviewer per level, strictly on its producer's obligation list. So a review takes no NEW panel,
// and an existing review panel runs as its one agent.
//
// Keyed on the contract's capabilities — `attestsObligations`, or the reviewer side of
// `reviewProtocol` — never on an activity type. The shared panel machinery stays, dormant, and the
// panel-capable set (`domain/activity-panel.ts`) is empty since the review contracts dropped their
// consolidate mode (5.2): a producer panel (`_plans/design-panel.md`) is configured through them.
//
// Reads the contract registry, so it is never imported by a workflow.

import { isPanelCapable, panelRefusal } from '../domain/activity-panel.js';
import type { AgentIdentity } from '../domain/agent-identity.js';
import { contractReviews } from '../structured-contract/registry.js';

import { activityTypeDefinition } from './activity-types.js';

// Whether this activity type reviews, by its contract's capabilities. False for a type with no
// contract, or one whose contract is not registered in this process.
export function reviewsByContract(activityType: string): boolean {
  return contractReviews(activityTypeDefinition(activityType)?.structuredContract ?? null);
}

// Whether a new panel can be configured on this activity type — what the Activities page is
// told (`panelCapable`): its contract declares a consolidate mode, and it is not a review.
export function acceptsNewPanel(activityType: string): boolean {
  return isPanelCapable(activityType) && !reviewsByContract(activityType);
}

// Why this panel cannot be saved, or null when it can: a review is refused first, by capability,
// then `panelRefusal` judges the panel itself. Pure over the registry; never throws.
export function newPanelRefusal(
  activityType: string,
  consolidator: AgentIdentity | null,
  members: readonly AgentIdentity[],
): string | null {
  if (reviewsByContract(activityType)) {
    return `'${activityType}' is a review, and a review runs one reviewer: assign one agent to it. A review panel already saved runs as its consolidator alone.`;
  }
  return panelRefusal(activityType, consolidator, members);
}
