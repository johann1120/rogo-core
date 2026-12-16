import { renderSavedCompletion, type SavedCompletionView } from '@rogo/api-schemas';
// The plan-review verdict as a document: what was approved, what was sent
// back, and — the part that matters later — which requirements a human
// consciously accepted as out of scope, with the reason they gave.

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { crSubdirRel } from '../../deliverables/index.js';
import { factsUnder } from '../render.js';

import { planReviewCommentAnchor, type SubmitPlanReviewInput } from './schema.js';

const ARTIFACT_TYPE = 'plan_review_doc';

export interface RenderPlanReviewInput {
  completion?: SavedCompletionView;
  crNumber: number;
  crSlug: string;
  crTitle: string;
  payload: SubmitPlanReviewInput;
}

export function renderPlanReviewDocs(input: RenderPlanReviewInput): AgentArtifact[] {
  const dir = crSubdirRel(input.crNumber, input.crSlug, 'planning');
  const p = input.payload;
  const body = [
    `# Plan review — CR-${String(input.crNumber)} ${input.crTitle}`,
    ...(input.completion === undefined || renderSavedCompletion(input.completion) === ''
      ? []
      : [section('Completion', renderSavedCompletion(input.completion))]),
    section('Verdict', p.verdict === 'approve' ? '**Approved**' : '**Revision requested**'),
    section('Accepted as out of scope', renderOutOfScope(p)),
    section('Comments', renderComments(p, input.completion !== undefined)),
  ].join('\n\n');

  return [
    {
      relativePath: `${dir}/review.md`,
      content: `${body.trimEnd()}\n`,
      artifactType: ARTIFACT_TYPE,
    },
  ];
}

function section(heading: string, body: string): string {
  return `## ${heading}\n\n${body}`;
}

function renderOutOfScope(payload: SubmitPlanReviewInput): string {
  if (payload.acceptedOutOfScope.length === 0) {
    return 'None — every requirement lands in a phase.';
  }
  return payload.acceptedOutOfScope.map((e) => `- **${e.id}** — ${e.reason}`).join('\n');
}

function renderComments(payload: SubmitPlanReviewInput, hasCompletion: boolean): string {
  if (payload.comments.length === 0)
    return hasCompletion ? 'No domain findings.' : 'None — nothing the plan must change.';
  return payload.comments
    .map(
      (c) =>
        `- **${c.id}**${at(planReviewCommentAnchor(c))} · ${c.kind} — ${factsUnder(c.comment)}`,
    )
    .join('\n');
}

// A comment with no phase is about the plan as a whole; empty brackets would
// read as a phase nobody named.
function at(anchor: string | null): string {
  return anchor === null ? '' : ` (${anchor})`;
}
