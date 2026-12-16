import { renderSavedCompletion, type SavedCompletionView } from '@rogo/api-schemas';
// The final review as a document: what was decided about the change request
// as a whole, and every issue found on the way there.
//
// It sits at the CR docs root rather than under a stage subdir because that
// is what it is about — not the assessment, not the design, not one phase's
// implementation, but the change request as one thing. Every version survives
// in the step trail (`steps/<stepId>/cycle-<k>/`).

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crDocsDirRel } from '../../deliverables/index.js';
import type { AdoptedAssumption } from '../../domain/adopted-assumptions.js';
import {
  ADOPTED_ASSUMPTIONS_FOR_REQUESTER,
  ADOPTED_ASSUMPTIONS_HEADING,
  adoptedAssumptionList,
} from '../../domain/adopted-assumptions.js';
import { factsAfterDash, factsInline } from '../render.js';

import type { CrReviewIssue, SubmitReviewInput } from './schema.js';

const ARTIFACT_TYPE = 'cr_review_doc';

export interface RenderCrReviewInput {
  completion?: SavedCompletionView;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitReviewInput;
  // The requester questions Rogo answered with the design triage's stated
  // assumption (pipeline-efficiency #13). Absent or empty = no section.
  adoptedAssumptions?: readonly AdoptedAssumption[] | undefined;
}

export function renderCrReviewDocs(input: RenderCrReviewInput): AgentArtifact[] {
  const dir = crDocsDirRel(input.crNumber, input.crSlug);
  const adopted = input.adoptedAssumptions ?? [];
  const body = [
    `# Final review — CR-${String(input.crNumber)} ${input.crTitle}`,
    ...(input.completion === undefined || renderSavedCompletion(input.completion) === ''
      ? []
      : [section('Completion', renderSavedCompletion(input.completion))]),
    section('Verdict', renderVerdict(input.payload)),
    section('Issues', renderIssues(input.payload.issues, input.completion !== undefined)),
    // Listed for the requester where the change is decided, only when there
    // are any: the one place before the merge they are asked to look.
    ...(adopted.length > 0
      ? [
          section(
            ADOPTED_ASSUMPTIONS_HEADING,
            `${ADOPTED_ASSUMPTIONS_FOR_REQUESTER}\n\n${adoptedAssumptionList(adopted)}`,
          ),
        ]
      : []),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/final-review.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

function renderVerdict(payload: SubmitReviewInput): string {
  const label = payload.decision === 'approved' ? '**Approved for merge**' : '**Merge blocked**';
  return `${label}\n\n${factsInline(payload.comments)}`;
}

function renderIssues(issues: readonly CrReviewIssue[], hasCompletion: boolean): string {
  if (issues.length === 0)
    return hasCompletion
      ? 'No domain findings.'
      : 'None — nothing the change request must change before merge.';
  return issues
    .map((issue) => `- **${issue.severity}**${factsAfterDash(issue.description)}`)
    .join('\n');
}
