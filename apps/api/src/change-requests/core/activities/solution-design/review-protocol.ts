// The solution design's review-protocol adapter (design-review-convergence 8.2): its decisions
// are the ones it already carries — the
// approach chosen over its alternatives, and each recorded design decision — so it gains no
// `decisions` field of its own. What changed between two revisions is named by the design's
// parts (`parts.ts`): a top-level field, a `###` sub-part of the approach's narrative, a
// component by key, a decision, an alternative or a claim by id — the parts a revise edits. A review
// anchors to a rendered section (`design#approach`, `design-review/targets.ts`); `partsAt` maps it
// back onto the parts that section renders (`renderers.ts`) — many to many. An interface is a part
// by its id (`interface I2`, design-levels-adoption 5.1).

import type { DoerDecision } from '@rogo/api-schemas';
import { LEGACY_DESIGN_FIELDS } from '@rogo/api-schemas';
import { sectionSlug } from '@rogo/api-schemas/primitives';
import type { Locator } from '../../../../shared/core/domain/citation/index.js';
import {
  isClaimLocator,
  matchName,
  parseLocator,
  sectionsOf,
} from '../../../../shared/core/domain/citation/index.js';
import type { DoerProtocolAdapter } from '../../review-protocol/adapter.js';
import { changedKeys, namedBy } from '../../review-protocol/adapter.js';

import type { DesignGateContext } from './gate.js';
import {
  applyDesignEdits,
  designFieldsOf,
  designPartsOf,
  designPartValue,
  narrativeEntriesOf,
  narrativeParts,
} from './parts.js';
import type { SubmitDesignInput } from './schema.js';

// The parts compared one by one; every other top-level field is compared whole. `replies` — a past
// delivery's answers to the retired review threads (5.4) — is no part of the work.
const KEYED = new Set([
  'components',
  'decisions',
  'alternatives',
  'claims',
  'interfaces',
  'replies',
]);
const LEGACY_FIELDS: ReadonlySet<string> = new Set(LEGACY_DESIGN_FIELDS);

export const solutionDesignProtocol: DoerProtocolAdapter<SubmitDesignInput, DesignGateContext> = {
  side: 'doer',
  anchorKinds: ['section'],
  contextOf: (ctx) => ctx.reviewProtocol,
  decisionsOf: designDecisionsOf,
  whatChanged: (prev, next) => [
    // The fields only a design stored before 5.2 carries are no part: carried, never edited.
    ...changedKeys(designFieldsOf(prev), designFieldsOf(next), (entry) => entry.field).filter(
      (field) => !KEYED.has(field) && !LEGACY_FIELDS.has(field),
    ),
    // `approach.narrative` by its `###` sub-parts (obligation-list-review 3.2), never whole.
    ...changedKeys(narrativeEntriesOf(prev), narrativeEntriesOf(next), (part) => part.id).map(
      (id) => `narrative ${id}`,
    ),
    ...changedKeys(prev.components, next.components, (c) => c.key ?? c.name).map(
      (key) => `component ${key}`,
    ),
    ...changedKeys(prev.decisions, next.decisions, (d) => d.id).map((id) => `decision ${id}`),
    ...changedKeys(prev.alternatives, next.alternatives, (a) => a.id).map(
      (id) => `alternative ${id}`,
    ),
    ...changedKeys(prev.claims ?? [], next.claims ?? [], (c) => c.id).map((id) => `claim ${id}`),
    ...changedKeys(prev.interfaces ?? [], next.interfaces ?? [], (i) => i.id).map(
      (id) => `interface ${id}`,
    ),
  ],
  partsAt: designPartsAt,
  // A revise edits these parts (obligation-list-review-and-scoped-revision 3.2, `parts.ts`).
  partsOf: designPartsOf,
  apply: applyDesignEdits,
  partValue: designPartValue,
  // Its statements of current behaviour (verified-review-cycle 11.1, as the detailed design's,
  // 1.3); a design stored before claims states none.
  claimsOf: (payload) => payload.claims ?? [],
};

// The parts each rendered section draws from, by document and heading slug (`renderers.ts`). The
// approach's `###` sub-parts of its narrative (`narrative <slug>`) sit under its one section.
// A section Rogo fills itself (impact neighbours, the review summary's bookkeeping) names none.
// The interface and data-model changes, the analyses and the verification are no part of the
// architect's (design-levels-adoption 5.2): their sections name none — a design stored with them
// carries them unedited.
const COVERAGE = ['component *', 'notAddressed', 'derivedRequirements'];
const DESIGN_SECTION_PARTS: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>> = new Map(
  Object.entries({
    design: {
      'high-level-design': ['highLevel', 'component *'],
      context: ['context'],
      'current-behaviour': ['claim *'],
      goals: ['goals'],
      'non-goals': ['nonGoals'],
      approach: ['approach', 'narrative *'],
      components: ['component *'],
      // A design from before the functional area list (15-functional-domain-gates) …
      'map-proposal': ['mapProposal'],
      // … and one with it: the list this design leaves, and what it dropped.
      'functional-areas': ['functionalAreas', 'droppedFunctionalAreas'],
      interfaces: ['interface *'],
      assumptions: ['assumptions'],
      coverage: COVERAGE,
      'open-questions': ['openQuestions'],
    },
    alternatives: {
      'do-nothing': ['alternative *'],
      'alternatives-considered': ['alternative *'],
    },
    decisions: {
      'one-way-doors': ['decision *'],
      'two-way-doors': ['decision *'],
    },
    risks: {
      'risk-register': ['risks'],
    },
    traceability: {
      coverage: COVERAGE,
      'not-addressed': ['notAddressed'],
    },
    'open-questions': { 'open-questions': ['openQuestions'] },
    'review-summary': {
      summary: ['approach'],
      'coverage-state': COVERAGE,
    },
  }).map(([doc, sections]) => [doc, new Map(Object.entries(sections))] as const),
);

// A section id as a review or an answer's locator spells it — `design#approach`,
// `design.md#Approach`, `_rogo/changes/cr-5/design/design.md#Approach`, a bare `Approach` — to the
// parts it renders; a bare heading names its section in every document that has it. Read as the
// citation reader reads it (`sectionTargetOf`); a heading matches a rendered section by the
// reader's one rule (`matchName`, `sectionSlug` — for these ASCII headings the same key `slugify`
// gave), and a heading of the approach's narrative (`design.md#Side effects`, `#Риски`) names the
// sub-part that holds it (`narrativePartsNamed`). A claim anchor (`claim:k3`, or
// `claim:solution_architect/k3` — verified-review-cycle 1.4) names that claim's part, `claim k3`;
// one naming another producer's claim names none of this design's parts.
function designPartsAt(anchor: string, payload: SubmitDesignInput): string[] {
  const cited = parseLocator(anchor);
  if (isClaimLocator(cited)) {
    const { id, producer } = cited.claim;
    return producer === undefined || producer === ACTIVITY ? [`claim ${id}`] : [];
  }
  const target = sectionTargetOf(cited);
  if (target === null) return [];
  const sections = [...DESIGN_SECTION_PARTS]
    .filter(([doc]) => target.doc === null || doc === target.doc)
    .flatMap(([, parts]) =>
      namedBy(matchName(target.heading, [...parts.keys()])).flatMap((key) => parts.get(key) ?? []),
    );
  const narrative =
    target.doc === null || target.doc === NARRATIVE_DOC
      ? narrativePartsNamed(target.heading, payload.approach.narrative)
      : [];
  return [...new Set([...sections, ...narrative])];
}

// Its activity type: the producer a claim of its own may be cited with.
const ACTIVITY = 'solution_architect';
// The document the approach's narrative renders into.
const NARRATIVE_DOC = 'design';
// What a narrative is read as when its sections are read: markdown (`sectionsOf` reads by the
// extension).
const NARRATIVE_FILE = 'narrative.md';

/** A design anchor read as a section: its document's slug (null: any document) and its heading. */
export interface SectionTarget {
  readonly doc: string | null;
  readonly heading: string;
}

/**
 * The section a design anchor names, read by the citation reader (`parseLocator`): the `#` section
 * of a file, its document the file's base name less `.md`, slugged (`sectionSlug`) — a path outside
 * the repository still names its document; or a bare name (`Approach`, `threat-model-stride`) or a
 * spaced one (`Risk register`) as a heading of any document. Null when the anchor names no section:
 * a path with a line, or a file with no `#`.
 */
export function sectionTargetOf(locator: Locator): SectionTarget | null {
  if (locator.section !== undefined) {
    const file = (locator.path ?? locator.outside ?? '').replaceAll('\\', '/');
    const base = file.slice(file.lastIndexOf('/') + 1);
    const doc = sectionSlug(base.endsWith(MARKDOWN) ? base.slice(0, -MARKDOWN.length) : base);
    return { doc: doc === '' ? null : doc, heading: locator.section };
  }
  if (locator.path === null) {
    return locator.name === undefined ? null : { doc: null, heading: locator.name };
  }
  return locator.bare === true ? { doc: null, heading: locator.path } : null;
}

const MARKDOWN = '.md';

/**
 * The narrative sub-parts (`narrative <id>`) holding a heading `heading` names: every section of a
 * sub-part's text (`sectionsOf` — its `###` heading, and any deeper one under it), matched by the
 * reader's rule (`matchName`); a heading two sub-parts hold names both. `[]` when none holds it.
 */
export function narrativePartsNamed(heading: string, narrative: string): string[] {
  const held = narrativeParts(narrative).flatMap((part) =>
    sectionsOf(NARRATIVE_FILE, part.text).map((section) => ({ id: part.id, name: section.name })),
  );
  const names = held.map((entry) => entry.name);
  const named = new Set(namedBy(matchName(heading, names)));
  const parts = held.filter((entry) => named.has(entry.name)).map((entry) => entry.id);
  return [...new Set(parts)].map((id) => `narrative ${id}`);
}

function designDecisionsOf(payload: SubmitDesignInput): DoerDecision[] {
  const approach: DoerDecision[] =
    payload.alternatives.length === 0
      ? []
      : [
          {
            choice: (payload.approach.summary[0] ?? 'the approach').slice(0, 300),
            rejected: payload.alternatives.slice(0, 8).map((a) => a.title.slice(0, 300)),
            reason: payload.alternatives
              .map((a) => `${a.title}: ${a.whyRejected.join(' ')}`)
              .join(' ')
              .slice(0, 600),
          },
        ];
  return [
    ...approach,
    ...payload.decisions.map((decision) => ({
      choice: `${decision.title}: ${decision.decision}`.slice(0, 300),
      rejected: [],
      reason: decision.context.slice(0, 600),
    })),
  ];
}
