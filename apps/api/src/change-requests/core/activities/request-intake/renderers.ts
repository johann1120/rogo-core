// The request-intake contract's renderers: the assessment document set the
// intake has always written (core/intake/assessment/renderers.ts), driven by
// the submitted payload plus what the draft still holds (asked-but-unanswered
// questions surface as open questions on a degraded run).

import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { renderAssessmentDocs } from '../../intake/assessment/renderers.js';
import type { RenderContext } from '../../structured-contract/index.js';

import type { RequestIntakeGateContext } from './gate.js';
import type { SubmitAssessmentInput } from './schema.js';

export function renderRequestIntakeDocs(
  payload: SubmitAssessmentInput,
  ctx: RenderContext,
  gateCtx: RequestIntakeGateContext,
): AgentArtifact[] {
  return renderAssessmentDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
    decisions: payload.decisions,
    askedQuestions: gateCtx.draft.askedQuestions(),
    factSheet:
      gateCtx.factSheet === null ? {} : (gateCtx.factSheet as unknown as Record<string, unknown>),
    degraded: ctx.degraded,
  });
}
