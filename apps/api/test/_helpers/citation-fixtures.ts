// Fixtures the citation reader's specs share (_plans/one-citation-reader-and-shared-helpers.md,
// 3.6): the one-obligation document a gate is asked to accept a citation for, the profile that
// delivers it, a `holds` answer citing a locator, a plan re-id'd to the `P1.S5` form the planner's
// prompt names, and a typed listing built from a list of files.

import type { CompiledDocument, DocumentConformance } from '@rogo/api-schemas';

import type { DocumentProfile } from '../../src/governance/core/document-driven-governance/profile.js';
import type { Listing, ListingKind } from '../../src/shared/core/domain/citation/index.js';

/** The CR docs dir the contract spec's doers render under. */
export const CITABLE_DOCS = '_rogo/change-requests/CR-12-citable';

/**
 * A rule whose statement is its one `must` obligation, answered with `evidence`. `answeredInWork`:
 * a designer's or a planner's `holds` must cite the work its submit renders (a design section, a
 * plan step), not code already there.
 */
export function citationRule(
  id: string,
  evidence: CompiledDocument['evidence'] = 'cite_file',
  answeredInWork = false,
): CompiledDocument {
  return {
    id,
    title: `Rule ${id}`,
    description: 'A rule a citation answers.',
    kind: 'rule',
    status: 'active',
    concerns: ['process'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence,
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/rules/${id}.md`,
    body: '## Statement\n\nThe thing holds.',
    bodySections: [],
    statement: 'The thing holds.',
    digest: '0123abcd',
    ...(answeredInWork && { answeredInWork: true }),
  };
}

/** The profile that delivers `documents` to `activityType`, rows owed. */
export function citationProfile(
  activityType: string,
  documents: readonly CompiledDocument[],
): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'citation',
    warnings: [],
    rowsOwed: true,
    entries: documents.map((entry) => ({ ...entry, matchedBy: [activityType] })),
  };
}

/** The answers to a rule's one obligation: `holds`, citing `locator`. */
export function citingAnswer(documentId: string, locator: string): DocumentConformance[] {
  return [{ documentId, status: 'holds', items: [{ n: 1, status: 'holds', locator }] }];
}

// What `reIdPlan` reads and rewrites of a plan payload: its phases' and steps' ids, and the ids
// their `after` names.
interface PlanIds {
  readonly phases: readonly {
    readonly id: string;
    readonly after?: readonly { readonly phaseId: string }[];
    readonly steps: readonly { readonly id: string; readonly after?: readonly string[] }[];
  }[];
}

/**
 * The plan with its phases re-id'd `P1`, `P2`, … in order, and each phase's steps `S1`, `S2`, …
 * within it — the `plan.yaml#P2.S3` form the planner's prompt names. A phase's `after` and a
 * step's `after` are re-mapped to the new ids; everything else is kept.
 */
export function reIdPlan<T extends PlanIds>(plan: T): T {
  const phaseIds = new Map(plan.phases.map((phase, index) => [phase.id, `P${String(index + 1)}`]));
  return {
    ...plan,
    phases: plan.phases.map((phase) => {
      const stepIds = new Map(phase.steps.map((step, index) => [step.id, `S${String(index + 1)}`]));
      return {
        ...phase,
        id: phaseIds.get(phase.id) ?? phase.id,
        ...(phase.after !== undefined && {
          after: phase.after.map((edge) => ({
            ...edge,
            phaseId: phaseIds.get(edge.phaseId) ?? edge.phaseId,
          })),
        }),
        steps: phase.steps.map((step) => ({
          ...step,
          id: stepIds.get(step.id) ?? step.id,
          ...(step.after !== undefined && {
            after: step.after.map((id) => stepIds.get(id) ?? id),
          }),
        })),
      };
    }),
  };
}

/**
 * A typed listing (3.7) of `files`, each a file, with every directory above one listed as a
 * directory; `kinds` sets or overrides a path's kind (a symlink, an empty directory), and
 * `unwalked` names directories the walk skipped.
 */
export function listingOf(
  files: Iterable<string>,
  kinds: Readonly<Record<string, ListingKind>> = {},
  unwalked: readonly string[] = [],
): Listing {
  const entries = new Map<string, ListingKind>();
  for (const file of files) {
    const segments = file.split('/');
    for (let length = 1; length < segments.length; length += 1) {
      entries.set(segments.slice(0, length).join('/'), 'directory');
    }
    entries.set(file, 'file');
  }
  for (const [path, kind] of Object.entries(kinds)) entries.set(path, kind);
  return { entries, unwalked: new Set(unwalked) };
}
