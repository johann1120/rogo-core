// The system commit/close activity types, declared in code (doc-catalog
// decision 2026-09-01) — see `activity-types.ts` for the registry contract.

import type { ActivityTypeDefinition } from '../definition.js';

export const phaseCommitter: ActivityTypeDefinition = {
  type: 'phase_committer',
  displayName: 'Phase Committer',
  mode: 'system',
  role: 'committer',
  outputShape: 'system_result',
  stage: 'implementation',
  live: true,
  // The commit activity computes the scope verdict, so it needs the areas the
  // assessment classified this CR under (code-map Phase 7.2). Optional: a CR
  // that skipped intake records `unclassified` rather than failing. The
  // design's output too: an area the design proposed — and approval wrote to
  // the branch — is expected ground for this CR's code, not a scope breach
  // (architect-grooms-the-code-map Phase 4).
  contextRequirements: [
    { kind: 'prior_output', activity_type: 'request_intake', required: false },
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
  ],
  concerns: ['process'],
};

export const phaseCloser: ActivityTypeDefinition = {
  type: 'phase_closer',
  displayName: 'Phase Closer',
  mode: 'system',
  role: 'closer',
  outputShape: 'system_result',
  stage: 'implementation',
  live: true,
  contextRequirements: [],
  concerns: ['process'],
};

export const crCloser: ActivityTypeDefinition = {
  type: 'cr_closer',
  displayName: 'CR Closer',
  mode: 'system',
  role: 'closer',
  outputShape: 'system_result',
  stage: 'close',
  live: true,
  // No `integration_review` prior output: the closer is TOLD the integration decision the
  // workflow kept from that step's result (`stepParameters.integration`), never read off its
  // record, a read model projected after the signal (closer-lands-on-workflow-verdict).
  contextRequirements: [
    // The assumptions Rogo adopted for the requester (pipeline-efficiency
    // #13), listed in the pull request body. Optional: a CR whose design stage
    // never ran adopted none.
    { kind: 'prior_output', activity_type: 'design_triage', required: false },
  ],
  // Closing a CR writes the paper trail — decision docs, PR body, records.
  concerns: ['process', 'documentation'],
};
