// The functional areas a design changes in the code map, read one way for every reader
// (plan-review-on-the-shared-doer-reviewer-base 2.7, inventory §7.2): its functional area list's
// `new` and `amend` entries (15-functional-domain-gates) — or, on a design from before the list,
// its `mapProposal`'s `add` and `amend` entries. The list wins whenever the design carries one.
//
// - `designAreaChanges(design)`: off a validated design (the architect's `toOutput`, its area
//   check, the detailed design's own list).
// - `readDesignAreaChanges(payload)`: off a stored payload, entry by entry — one entry a later
//   schema no longer accepts never hides the others (the web's map-change note).
//
// `created` is what the architect hoists as `proposedAreas` and what an area check accepts beside
// the map's; `amended` is the rest of what approving the design changes. Pure.

import { isRecord } from '../../primitives/records.js';
import { crFunctionalAreaEntrySchema } from '../functional-area-list.js';
import { mapProposalSchema } from './solution-design.js';

/** What a design changes in the code map, by functional area id, each in the design's order. */
export interface DesignAreaChanges {
  // The functional areas it creates: the list's `new` entries, else `mapProposal`'s `add`s.
  readonly created: string[];
  // The ones it amends: the list's `amend` entries, else `mapProposal`'s `amend`s.
  readonly amended: string[];
}

/** The parts of a design its area changes are read off. */
export interface DesignAreaSource {
  readonly functionalAreas?:
    | readonly { readonly status: string; readonly functionalAreaId: string }[]
    | undefined;
  readonly mapProposal?:
    | readonly { readonly kind: string; readonly functionalArea: string }[]
    | undefined;
}

/** A validated design's area changes: its list's, or — with no list — its map proposal's. */
export function designAreaChanges(design: DesignAreaSource): DesignAreaChanges {
  const list = design.functionalAreas;
  if (list !== undefined) {
    return {
      created: list
        .filter((entry) => entry.status === 'new')
        .map((entry) => entry.functionalAreaId),
      amended: list
        .filter((entry) => entry.status === 'amend')
        .map((entry) => entry.functionalAreaId),
    };
  }
  const proposals = design.mapProposal ?? [];
  return {
    created: proposals.filter((entry) => entry.kind === 'add').map((entry) => entry.functionalArea),
    amended: proposals
      .filter((entry) => entry.kind === 'amend')
      .map((entry) => entry.functionalArea),
  };
}

/**
 * A stored design payload's area changes: a `functionalAreas` array is its list (each entry read
 * through `crFunctionalAreaEntrySchema`), else its `mapProposal` (each through
 * `mapProposalSchema`); an entry that does not parse is left out. Never throws.
 */
export function readDesignAreaChanges(payload: unknown): DesignAreaChanges {
  const design = isRecord(payload) ? payload : {};
  const listed = design['functionalAreas'];
  if (Array.isArray(listed)) {
    return designAreaChanges({
      functionalAreas: listed.flatMap((entry: unknown) => {
        const parsed = crFunctionalAreaEntrySchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      }),
    });
  }
  const proposals = design['mapProposal'];
  return designAreaChanges({
    mapProposal: Array.isArray(proposals)
      ? proposals.flatMap((entry: unknown) => {
          const parsed = mapProposalSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        })
      : [],
  });
}
