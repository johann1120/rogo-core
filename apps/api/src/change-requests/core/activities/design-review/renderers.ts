import { renderSavedCompletion, type SavedCompletionView } from '@rogo/api-schemas';
// The review verdict as a document (design-stage req §18): what was decided,
// on which revision, on what conditions, and what still has to be fixed.
//
// Rendered rather than left in the record because a verdict a human has to
// query the database to read is a verdict nobody reads. The conditions in
// particular travel forward — planning discharges them — so they need to be
// somewhere a person looking at the CR will actually see them.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { factsAfterDash, factsUnder } from '../render.js';

import type { DesignReviewVerdict } from './schema.js';

const ARTIFACT_TYPE = 'design_review_doc';

export interface RenderDesignReviewInput {
  completion?: SavedCompletionView;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: DesignReviewVerdict;
}

// Where a review family's verdict lands under `design/`, and its title. The architect's review
// writes `review.md`; the detailed design's its own file, so neither verdict overwrites the other
// (_plans/mvp-rework/07-design-split.md).
export interface DesignReviewDocument {
  file: string;
  title: string;
}

export const DESIGN_REVIEW_DOCUMENT: DesignReviewDocument = {
  file: 'review.md',
  title: 'Design review',
};

export function renderDesignReviewDocs(
  input: RenderDesignReviewInput,
  document: DesignReviewDocument = DESIGN_REVIEW_DOCUMENT,
): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'design');
  const body = [
    `# ${document.title} — CR-${String(input.crNumber)} ${input.crTitle}`,
    ...(input.completion === undefined || renderSavedCompletion(input.completion) === ''
      ? []
      : [section('Completion', renderSavedCompletion(input.completion))]),
    section('Verdict', renderVerdict(input.payload)),
    section('Conditions', renderConditions(input.payload)),
    section('Comments', renderComments(input.payload, input.completion !== undefined)),
    section('Answered questions', renderAnswers(input.payload)),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/${document.file}`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

function renderVerdict(payload: DesignReviewVerdict): string {
  const label = {
    approve: 'Approved',
    approve_with_conditions: 'Approved with conditions',
    revise: 'Revision requested',
  }[payload.verdict];
  return `**${label}** — revision ${String(payload.revisionId)}`;
}

function renderConditions(payload: DesignReviewVerdict): string {
  if (payload.conditions.length === 0) return 'None — the approval carries no conditions.';
  return payload.conditions
    .map((c) => `- **${c.id}** (checked at ${c.checkAt}) — ${c.condition}`)
    .join('\n');
}

function renderComments(payload: DesignReviewVerdict, hasCompletion: boolean): string {
  if (payload.comments.length === 0)
    return hasCompletion ? 'No domain findings.' : 'None — nothing the design must change.';
  return payload.comments
    .map((c) => `- **${c.id}** \`${c.doc}#${c.sectionId}\` · ${c.kind} — ${factsUnder(c.comment)}`)
    .join('\n');
}

function renderAnswers(payload: DesignReviewVerdict): string {
  if (payload.mustAnswer.length === 0) return 'None — the design left no must-answer questions.';
  return payload.mustAnswer
    .map((a) => `- **${a.questionId}**${factsAfterDash(a.answer)}`)
    .join('\n');
}
