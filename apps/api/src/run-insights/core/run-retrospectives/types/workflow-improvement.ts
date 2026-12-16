// `workflow_improvement@1` (_plans/cr-retro/run-retrospective-service.md, 3.3): what in the
// workflow can be improved — Rogo's prompts, contracts, harness and code, and the target repo's
// `_rogo/` documents, code map and code. It runs the audit's check set first, as evidence.

import { TARGET_AND_ROGO_CODE } from '../../run-analysis/kinds/kind.js';
import { retrospectiveKind, SHARED_INSTRUCTIONS } from '../payload.js';
import type { RunRetrospectiveType } from './type.js';

export const WORKFLOW_IMPROVEMENT = 'workflow_improvement@1';

const CATEGORIES = [
  'rework',
  'rejected_submit',
  'review_loop',
  'human_effort',
  'time',
  'document_conformance',
  'context',
  'tooling',
] as const;
type Category = (typeof CATEGORIES)[number];

const INSTRUCTIONS = [
  'Find what in this run’s workflow can be improved, so the next run goes better.',
  'Look at: rejected submits, reviews that sent work back, redos and retries, what a person had to do (tickets, comments, redos), where the time went, document conformance (documents delivered, claimed, verified), and how the same step went in earlier runs.',
  'Each finding proposes one change and names where it goes (target): Rogo’s prompts, contracts, harness or code (rogo_*), or the target repository’s _rogo/ documents, code map or code (target_*).',
  'The target repository is checked out at the run’s commits: cite a path at a commit the record names. Rogo’s source is there to understand, never to cite.',
  SHARED_INSTRUCTIONS,
].join('\n');

export const workflowImprovement: RunRetrospectiveType<Category> = {
  id: WORKFLOW_IMPROVEMENT,
  title: 'Workflow improvement',
  purpose: 'What in the workflow can be improved: prompts, contracts, harness, documents and code.',
  question: 'What in this run’s workflow can be improved, and where would each fix go?',
  categories: CATEGORIES,
  // The audit's current set (`CURRENT_AUDIT_SET`), so the evidence is what the CR's audit says.
  // A literal: nothing outside core/run-audit imports it (depcruise `run-audit-not-imported`);
  // run-retrospective-types.spec pins the two together.
  checks: 'audit@11',
  kind: retrospectiveKind<Category>({
    id: WORKFLOW_IMPROVEMENT,
    title: 'a workflow improvement retrospective',
    instructions: INSTRUCTIONS,
    categories: CATEGORIES,
    code: TARGET_AND_ROGO_CODE,
  }),
  runs: { completed: 'auto', failed: 'offered', cancelled: 'offered' },
};
