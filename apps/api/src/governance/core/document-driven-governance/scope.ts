// Path scoping at delivery (pipeline-efficiency #12a) — the files one
// activity's slice of the document profile is matched against.
//
// The committed `documents-profile.json` is the CR-wide superset, resolved
// once at design triage before any file is known, so a `paths`-scoped
// document used to reach every step it was addressed to — and every blocking
// one cost a conformance row from each. Once the files ARE known, an activity
// that declares `documentPaths` is matched against them: the plan file's (the
// phase's at a phase step, the whole plan's at CR level) or the phase's
// working tree. The filter runs on the committed profile, from files every
// host of the same run reads alike, so a producer and its reviewers at the
// same point are shown the same set, and the gate scores the set the prompt
// showed (both read `AgentContext.documents`).
//
// Pure: `resolve.ts` does the reads (the plan through `IPlanFileStore`, the
// one reader of that file) and hands the results here.

import type { PlanFile } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { ActivityTypeDefinition } from '../../../change-requests/core/activities/definition.js';
import { planPhaseAt } from '../../../change-requests/core/activities/phase-planner/render.js';
import type { GeneratedPathProvenance } from '../../../change-requests/core/domain/worktree-path-policy.js';
import { byteOrder, gateNowOf } from '../../../change-requests/core/gate-history/now.js';
import type { ChangedFile } from '../../../shared/core/ports/GitService.port.js';

export type DocumentPathSource = NonNullable<ActivityTypeDefinition['documentPaths']>;

// The files an activity's documents are matched against, or `null` for the
// superset — with the reason when a declared source could not be read (the
// caller logs it). Over-delivering costs bytes; under-delivering hides an
// obligation, so every failure lands on the superset.
export type ScopedPaths = { paths: string[] } | { paths: null; reason?: string };

/**
 * The files the plan says the change touches: one phase's (its own `files`
 * and every step's) when `phaseNumber` is set — the row's POSITION, the join
 * `planPhaseAt` documents — or every phase's at CR level. `plan` is what
 * `IPlanFileStore.read` returned: null when the file is absent or invalid.
 */
export function planScopedPaths(plan: PlanFile | null, phaseNumber: number | null): ScopedPaths {
  if (plan === null) return { paths: null, reason: 'no readable plan file' };
  if (phaseNumber === null) {
    return { paths: normalised(plan.phases.flatMap((phase) => phaseFiles(phase))) };
  }
  const phase = planPhaseAt(plan, phaseNumber);
  if (phase === null) {
    return { paths: null, reason: `the plan has no phase ${String(phaseNumber)}` };
  }
  return { paths: normalised(phaseFiles(phase)) };
}

/**
 * The phase's uncommitted files — the gate's "Now" rule (`gateNowOf`): the
 * rows of `changedFiles(<branch head>, null)` minus generated exports. Authored governance counts.
 */
export function workingTreeScopedPaths(
  rows: readonly ChangedFile[],
  crDocsDirRel: string,
  provenance?: GeneratedPathProvenance,
): string[] {
  return normalised(gateNowOf(rows, crDocsDirRel, provenance).files.map((file) => file.path));
}

function phaseFiles(phase: PlanFile['phases'][number]): string[] {
  return [...phase.files, ...phase.steps.flatMap((step) => step.files)];
}

// Repo paths (`normalizeRepoPath`), each once, in git's order — the same set whatever order a
// planner listed them in. The root, and a path that is not a repo path (absolute, or using `..`),
// name no file and are left out.
function normalised(paths: readonly string[]): string[] {
  const clean = paths.flatMap((p) => normalizeRepoPath(p) ?? []);
  return [...new Set(clean.filter((p) => p !== ''))].toSorted(byteOrder);
}
