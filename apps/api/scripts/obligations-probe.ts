// What one activity is delivered from a repo's `_rogo/` documents, and the obligations it owes —
// the pipeline's own functions, in the pipeline's order: compile the catalog → `buildDocumentProfile`
// over every live activity (the CR-wide superset design triage commits) → `profileForActivity`
// with the activity's own definition (its type, role and concerns, as the context gatherer hands
// them) → `obligationLedgerFor` on the delivered entries. Areas are expanded the way delivery
// expands a CR's classification (`crFactsFor`: every area that meets one, former ids included);
// the first is the primary.
//
// One owner of the probe: `pnpm obligations:list` prints it, and the delivered-obligations
// baseline (`test/unit/governance/delivered-obligations-baseline.spec.ts`) pins it, so the two
// can never disagree on what an activity receives.

import type { DocumentIndex, ObligationLedger, Rigor } from '@rogo/api-schemas';

import type { ActivityTypeDefinition } from '../src/change-requests/core/activities/activity-types.js';
import { liveActivityTypes } from '../src/change-requests/core/activities/activity-types.js';
import type { RepoSource } from '../src/governance/core/code-map-driven-governance/cr-read-scope.js';
import { activityDocumentFacts } from '../src/governance/core/document-driven-governance/activity-facts.js';
import { compileDocumentIndex } from '../src/governance/core/document-driven-governance/compile.js';
import type { DocumentProfile } from '../src/governance/core/document-driven-governance/profile.js';
import {
  buildDocumentProfile,
  profileForActivity,
} from '../src/governance/core/document-driven-governance/profile.js';
import {
  crFactsFor,
  diskRepoSource,
} from '../src/governance/core/document-driven-governance/resolve.js';
import type { DocumentCrFacts } from '../src/governance/core/document-driven-governance/select.js';
import { obligationLedgerFor } from '../src/governance/core/obligation-ledger/ledger.js';

// What a probe is asked about the change: its areas (first is the primary), its request kind and
// its process floor. Null on an axis: not known — the superset.
export interface ProbeChange {
  readonly areas: readonly string[] | null;
  readonly requestKind: string | null;
  readonly rigor: Rigor | null;
}

export interface ProbeRepo {
  readonly index: DocumentIndex;
  readonly source: RepoSource;
}

export interface ActivityProbe {
  readonly profile: DocumentProfile;
  readonly ledger: ObligationLedger;
}

/** The repo read once: its compiled catalog and the files its code map is compiled from. */
export async function openProbeRepo(repo: string): Promise<ProbeRepo> {
  const [index, source] = await Promise.all([compileDocumentIndex(repo), diskRepoSource(repo)]);
  return { index, source };
}

/** The CR facts delivery would use for this change (paths unknown: the superset). */
export async function probeCrFacts(
  source: RepoSource,
  change: ProbeChange,
): Promise<DocumentCrFacts> {
  const areas = change.areas;
  return {
    ...(await crFactsFor({
      source,
      areas:
        areas === null || areas.length === 0
          ? null
          : { primary: areas[0] ?? '', touched: areas.slice(1) },
    })),
    requestKind: change.requestKind,
    rigor: change.rigor,
  };
}

/**
 * What one activity is delivered for these facts, and the ledger it owes. `changedPaths` applies
 * the path filters as if the activity's files were known (null: the superset).
 */
export function probeActivity(
  index: DocumentIndex,
  definition: Pick<ActivityTypeDefinition, 'type' | 'role' | 'concerns'>,
  crFacts: DocumentCrFacts,
  changedPaths: string[] | null = null,
): ActivityProbe {
  const superset = buildDocumentProfile(index, liveActivityTypes(), crFacts);
  const profile = profileForActivity(superset, activityDocumentFacts(definition), {
    ...crFacts,
    changedPaths,
  });
  return { profile, ledger: obligationLedgerFor(profile.entries) };
}
