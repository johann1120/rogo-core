// The indexed surface of a change request (intake detailed design Phase 4):
// what the similarity index holds for each CR. The intake result writer
// indexes it when a CR is made and the backfill script re-indexes existing
// CRs with it, so both write byte-identical text.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';

import type { ChangeRequest } from '../../../../shared/core/domain/types.js';

// Title + restated ask + requirement statements + area ids; the title and the
// description when the CR has no assessment.
export function buildSimilarityText(
  cr: Pick<ChangeRequest, 'title' | 'description'>,
  submitted?: SubmitAssessmentInput,
): string {
  const parts = [cr.title];
  if (submitted) {
    parts.push(
      ...submitted.request.restated,
      ...submitted.requirements.flatMap((r) => [r.title, ...r.statement]),
      ...submitted.areas.map((a) => a.area),
    );
  } else if (cr.description !== null) {
    parts.push(cr.description);
  }
  return parts.join('\n');
}
