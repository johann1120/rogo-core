// The detailed design's review-protocol adapter (design-review-convergence 8.2): it makes no
// decisions of its own — those are the high-level design's — so its decisions are none. What
// changed between two revisions is named by its parts (`parts.ts`): a field, a narrative
// sub-part, a file by path, an artifact by kind and name, a claim by id. A review anchors to a
// rendered section (`detailed-design#files`); `partsAt` maps it back onto the parts that section
// renders.

import { sectionSlug } from '@rogo/api-schemas/primitives';
import {
  isClaimLocator,
  matchName,
  parseLocator,
} from '../../../../shared/core/domain/citation/index.js';
import type { DoerProtocolAdapter } from '../../review-protocol/adapter.js';
import { changedKeys, namedBy } from '../../review-protocol/adapter.js';
import { verificationLinksOf } from '../requirement-spec-links.js';
import { narrativePartsNamed, sectionTargetOf } from '../solution-design/review-protocol.js';

import type { DetailedDesignGateContext } from './gate.js';
import {
  applyDetailedDesignEdits,
  detailedDesignFieldsOf,
  detailedDesignPartsOf,
  detailedDesignPartValue,
  detailedLinesOf,
  detailedNarrativeEntriesOf,
} from './parts.js';
import type { SubmitDetailedDesignInput } from './schema.js';

export const detailedDesignProtocol: DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  DetailedDesignGateContext
> = {
  side: 'doer',
  anchorKinds: ['section'],
  contextOf: (ctx) => ctx.reviewProtocol,
  decisionsOf: () => [],
  whatChanged: (prev, next) => [
    ...changedKeys(detailedDesignFieldsOf(prev), detailedDesignFieldsOf(next), (e) => e.field),
    ...changedKeys(
      detailedNarrativeEntriesOf(prev),
      detailedNarrativeEntriesOf(next),
      (p) => p.id,
    ).map((id) => `narrative ${id}`),
    ...changedKeys(detailedLinesOf(prev), detailedLinesOf(next), (line) => line.key),
  ],
  partsAt: detailedDesignPartsAt,
  partsOf: detailedDesignPartsOf,
  apply: applyDetailedDesignEdits,
  partValue: detailedDesignPartValue,
  // Its statements of current behaviour (verified-review-cycle 1.3); a detail stored before
  // claims states none.
  claimsOf: (payload) => payload.claims ?? [],
  // A verification source (plan-review-on-the-shared-doer-reviewer-base 5.1): its `verification`
  // names, per requirement, the specs that will show it — what the developer's work below it is
  // held to wherever it ran (`code.requirement-specs`).
  verificationOf: (payload) => verificationLinksOf(payload),
  verificationNames: "the detailed design's verification names",
};

// The parts each section of `detailed-design.md` draws from (`renderers.ts`), by heading slug.
const SECTION_PARTS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    summary: ['summary'],
    'current-behaviour': ['claim *'],
    narrative: ['narrative *'],
    files: ['file *'],
    'other-artifacts': ['artifact *'],
    'interface-changes': ['interfaceChanges'],
    'data-model-changes': ['dataModelChanges'],
    analyses: ['analyses'],
    verification: ['verification'],
    diagrams: ['diagrams'],
    'open-questions': ['openQuestions'],
    'areas-beyond-the-high-level-design': ['file *', 'artifact *'],
    // The functional area list (15-functional-domain-gates), in place of "beyond".
    'functional-areas': ['functionalAreas', 'droppedFunctionalAreas'],
  }),
);

// A section id as a review or an answer's locator spells it — `detailed-design#files`,
// `detailed-design.md#Files`, a CR docs path, a bare `Files` — to the parts it renders, read as the
// citation reader reads it (`sectionTargetOf`) and matched by its one rule (`matchName`,
// `sectionSlug` — for these ASCII headings the same key `slugify` gave). A heading of the narrative
// (`#Side effects`, `#Риски`) names the sub-part that holds it (`narrativePartsNamed`); one no
// sub-part holds yet names the sub-part it would be (`narrative side-effects`). Another document's
// section, and an anchor that is no section (`src/a.ts:12`), name none. A claim anchor
// (`claim:k3`, verified-review-cycle 1.4) names that claim's part, `claim k3` — stated yet or not,
// as a would-be narrative sub-part is; one naming another producer's claim
// (`claim:solution_architect/k3`) names none of this detail's parts.
function detailedDesignPartsAt(anchor: string, payload: SubmitDetailedDesignInput): string[] {
  const cited = parseLocator(anchor);
  if (isClaimLocator(cited)) {
    const { id, producer } = cited.claim;
    return producer === undefined || producer === ACTIVITY ? [`claim ${id}`] : [];
  }
  const target = sectionTargetOf(cited);
  if (target === null || (target.doc !== null && target.doc !== DOC)) return [];
  const keys = namedBy(matchName(target.heading, [...SECTION_PARTS.keys()]));
  const parts = [
    ...keys.flatMap((key) => SECTION_PARTS.get(key) ?? []),
    ...narrativePartsNamed(target.heading, payload.narrative),
  ];
  if (parts.length > 0) return [...new Set(parts)];
  const slug = sectionSlug(target.heading);
  return slug === '' ? [] : [`narrative ${slug}`];
}

// The one document the detailed design renders, by its slug.
const DOC = 'detailed-design';
// Its activity type: the producer a claim of its own may be cited with.
const ACTIVITY = 'detailed_design';
