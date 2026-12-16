// The integration_review activity type, declared in code (doc-catalog
// decision 2026-09-01) — see `activity-types.ts` for the registry contract.
// A person (or a headless reviewer) tries the deployed preview and decides
// whether the change integrates (preview-deploy plan, Phase 2). Named
// `integration_review` so the existing reviewer heuristics (web
// `isReviewerActivity`, cr-test `isReviewer`, seed `REVIEWER_ACTIVITIES`)
// apply without a second convention.

import type { ActivityTypeDefinition } from '../definition.js';

export const integrationReview: ActivityTypeDefinition = {
  type: 'integration_review',
  displayName: 'Integration Review',
  mode: 'agent',
  role: 'reviewer',
  outputShape: 'review_decision',
  stage: 'close',
  live: true,
  contextRequirements: [{ kind: 'prior_output', activity_type: 'preview_deploy', required: false }],
  concerns: ['process'],
};
