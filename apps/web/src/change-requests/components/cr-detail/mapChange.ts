// `deriveMapChange` — bridges a gap the scope verdict alone can't close.
//
// `phase_committer`'s scope verdict computes `unexpectedAreas` by comparing
// where a phase's diff landed against the CR's ORIGINAL intake
// classification (`expectedAreas`). If this CR's own design proposed a brand
// new functional area (`submit_design`'s `mapProposal`, solution-design.ts)
// and code then lands there, the verdict has no way to know that was
// expected by the design — it just sees "an area the intake never named"
// and reports it as unexpected, same as a genuine stray change. This
// selector reads both records and says which of the "unexpected" areas are
// actually the CR's own design's doing, so `SummaryBody` can say so above
// the `ScopePanel` instead of leaving "not named" to read as a violation.

import { readDesignAreaChanges, scopeVerdictSchema } from '@rogo/api-schemas';

import { runTreeReader } from '../../lib/runTree';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import { contractPayload } from './stepPanelKit';

export interface MapChangeModel {
  readonly areas: readonly string[];
}

// The CR-level `solution_architect` record's own proposed area ids: every functional area it
// creates or amends — whatever the proposal does (a new functional area at any level, with a folder
// of its own or none, or an amendment that points a folder at an existing one), its id is the one
// code landing there is expected under. A design with the change request's functional area list
// (15-functional-domain-gates) names them there; a design from before it, in `mapProposal`. Read
// through the one derivation (`readDesignAreaChanges`), entry by entry: one entry a later schema
// no longer accepts must not hide the others.
//
// "Latest" follows the same convention `ActivityDetailPanel` uses for every
// step: activity records for a type accumulate across attempts, and the last
// one in array order is the current run (`records.at(-1)`).
function latestProposedAreas(snapshot: CrSnapshot): readonly string[] {
  // The current run's designs (`runTree.ts`).
  const records = runTreeReader(snapshot)
    .currentRunRecords(null)
    .filter((r) => r.activityType === 'solution_architect');
  const latest = records.at(-1) ?? null;
  const changes = readDesignAreaChanges(contractPayload(latest));
  return [...changes.created, ...changes.amended];
}

// `record` is the SAME `phase_committer` record `ScopePanel` renders for this
// step — a specific phase's commit, not the whole CR. Returns `null` when
// there is nothing to say: no checked verdict, no unexpected areas, no
// design proposal, or no overlap between the two.
export function deriveMapChange(
  snapshot: CrSnapshot,
  record: ActivityRecordRow | null,
): MapChangeModel | null {
  const verdict = scopeVerdictSchema.safeParse(record?.outputData?.['scopeVerdict']);
  if (!verdict.success || verdict.data.kind !== 'checked') return null;
  if (verdict.data.unexpectedAreas.length === 0) return null;

  const proposedAreas = new Set(latestProposedAreas(snapshot));
  if (proposedAreas.size === 0) return null;

  const areas = verdict.data.unexpectedAreas.filter((area) => proposedAreas.has(area));
  if (areas.length === 0) return null;

  return { areas };
}
