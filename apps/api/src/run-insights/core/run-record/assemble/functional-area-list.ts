// Part `functional_area_list` (_plans/mvp-rework/15-functional-domain-gates.md, "Drift"): the
// change request's functional area list, every revision oldest first, as
// `change_requests.functional_area_list_revisions` keeps them — who added, dropped or changed which
// functional area, and the whole list after each. Read by the run audit's `run.coverage@2` (which
// stage missed functional areas) and its intake-classification read. A CR from before the list
// has no part.

import { jsonPart } from '../domain/part.js';
import type { FunctionalAreaListSource } from '../ports/RunSources.port.js';
import { type Assembled, type CrAssembler, type CrInput, NOTHING } from './assembler.js';

export const FUNCTIONAL_AREA_LIST_KIND = 'functional_area_list';
// The part's role in the manifest.
export const FUNCTIONAL_AREA_LIST_ROLE = 'functional-area-list';

export function functionalAreaListAssembler(source: FunctionalAreaListSource): CrAssembler {
  return {
    kind: FUNCTIONAL_AREA_LIST_KIND,
    async assemble({ changeRequestId }: CrInput): Promise<Assembled> {
      const revisions = await source.functionalAreaListOf(changeRequestId);
      if (revisions.length === 0) return NOTHING;
      return {
        parts: [
          {
            role: FUNCTIONAL_AREA_LIST_ROLE,
            part: jsonPart(FUNCTIONAL_AREA_LIST_KIND, { revisions }),
          },
        ],
        gaps: [],
      };
    },
  };
}
