// The scope verdict (code-map plan, Phase 7; requirements R5.5–R5.6).
//
// Compare what the change ACTUALLY touched against the areas the intake
// assessment classified it under, and record the answer.
//
// The verdict itself blocks nothing and fails nothing: it is a fact.
//
// R5.5 IS REVERSED for a change request with a functional area list
// (_plans/mvp-rework/15-functional-domain-gates.md). "An out-of-area change is
// frequently correct — a shared type, a caller, a test, a schema the change
// forced" still holds, so the list carries it: the coder records such a reach as
// a `touched` entry with its reason (`add_touched_functional_area`), and the
// refusals are the list's rules (`functional-area-check.ts`:
// `functional_area_off_list` and the rest, at the phase commit and the final
// review) — never this verdict, whose computation is unchanged. For a change
// request from before the list, as before:
//
//   - The judgement belongs to the review. This supplies the facts —
//     "12 files in `request-intake`, 2 in `api-schemas` which this CR did not
//     name" — and the reviewer decides whether that is a problem.
//   - A fence on the edit tools was never containment anyway: `Bash` is in the
//     developer tool set, so `sed -i`, `git apply` and a generated script walk
//     straight around it. Reading the RESULT covers every one of those with
//     one function.
//
// Pure and sync. It takes a compiled index and a path list, touches no
// filesystem and makes no query, so it drops into the existing commit
// activity with no new workflow call — which is what keeps it replay-safe.

import type { CompiledAreaIndex, ScopeVerdictWire } from '@rogo/api-schemas';
import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';

import { meetingIds } from './hierarchy.js';
import { resolveLabels } from './labels.js';

// The zod schema for this shape (plus the `unavailable` arm `commit.ts` adds)
// lives in `@rogo/api-schemas` (`scopeVerdictSchema`) — shared with the web's
// `ScopePanel` and this file's own `output-parsers.ts` reader, so there is one
// definition of the wire shape rather than a hand-duplicated mirror on each side.

/** The area a file was NOT expected to be in, or that nothing covers. */
export const UNCLAIMED = 'unclaimed';

export interface ContainedFile {
  path: string;
  status: 'in-scope' | 'out-of-scope';
  /**
   * The area the file belongs to: the first of `areas`. For an out-of-scope
   * file this is the interesting part — it names where the change actually
   * landed. `'unclaimed'` when no area covers it at all.
   */
  area: string;
  /**
   * Every functional area the file belongs to — a folder may carry several
   * (functional-area-hierarchy 2.2). Empty when it is unclaimed.
   */
  areas: string[];
}

export type ScopeVerdict =
  | {
      /**
       * The CR never ran intake, so there is no classification to judge
       * against. NOT a pass and NOT a failure: the reviewer is told the check
       * could not run and why. It does not fall back to
       * `metadata.requestedAreas` (R5.7).
       */
      kind: 'unclassified';
      reason: string;
      changedFiles: number;
    }
  | {
      kind: 'checked';
      /** The areas the assessment named: one primary plus any touched. */
      expectedAreas: string[];
      files: ContainedFile[];
      inScope: number;
      outOfScope: number;
      /** Areas the change touched that the CR did not name, deduped. */
      unexpectedAreas: string[];
    };

/**
 * Compare the changed paths against the CR's classified areas.
 *
 * Because it reads the RESULT rather than the means, `Bash`, `git apply`, a
 * generated script and a plain `Edit` are all covered by this one function.
 * Nothing about the developer tool set changes.
 */
export function checkContainment(
  changedPaths: readonly string[],
  crAreas: CrAreas | null,
  index: CompiledAreaIndex,
): ScopeVerdict {
  if (crAreas === null) {
    return {
      kind: 'unclassified',
      reason:
        'no intake assessment classified this change request, so there are no expected areas to compare against',
      changedFiles: changedPaths.length,
    };
  }

  const expected = new Set([crAreas.primary, ...crAreas.touched]);
  // A file is in scope when ANY of its functional areas meets ANY the CR
  // named — the same, above it or under it (functional-area-hierarchy 2.2):
  // a parent named covers its children's code, a child named its parent's.
  // Former ids resolve first (2.4). Siblings do not meet.
  const meeting = new Set(meetingIds(index, [...expected]));
  const files: ContainedFile[] = [];
  const unexpected = new Set<string>();

  for (const filePath of changedPaths) {
    const labels = resolveLabels(index, filePath);
    // Unclaimed by the code map's own rule, which in the central format also
    // takes a file only the root's policy governs (its `shared` is a default,
    // not a claim).
    const areas = labels.unclaimed ? [] : labels.areas;
    const inScope = areas.some((id) => meeting.has(id));
    if (!inScope) {
      if (areas.length === 0) unexpected.add(UNCLAIMED);
      for (const id of areas) unexpected.add(id);
    }
    files.push({
      path: filePath,
      status: inScope ? 'in-scope' : 'out-of-scope',
      area: areas[0] ?? UNCLAIMED,
      areas: [...areas],
    });
  }

  const outOfScope = files.filter((file) => file.status === 'out-of-scope').length;
  return {
    kind: 'checked',
    expectedAreas: [...expected],
    files,
    inScope: files.length - outOfScope,
    outOfScope,
    unexpectedAreas: [...unexpected].toSorted((a, b) => a.localeCompare(b)),
  };
}

/**
 * The verdict as one line of evidence for the reviewer (R5.6). Evidence, not
 * a verdict of its own — it states what happened and stops there, because the
 * next sentence ("and that is wrong") is the reviewer's to write. Takes the
 * wire type (`ScopeVerdict` plus the `unavailable` arm `commit.ts` adds) since
 * this is also what `output-parsers.ts` calls it with, straight off a parse.
 */
export function describeVerdict(verdict: ScopeVerdictWire): string {
  if (verdict.kind === 'unavailable') {
    return `Scope check unavailable: ${verdict.reason}.`;
  }
  if (verdict.kind === 'unclassified') {
    return `Scope check did not run: ${verdict.reason} (${String(verdict.changedFiles)} files changed).`;
  }
  if (verdict.files.length === 0) return 'No files changed.';

  // Grouped by each file's first functional area. A group is flagged when a
  // file in it is out of scope: the status already says whether the file met
  // what the CR named (`checkContainment`), so a file in a child of a named
  // area is not flagged for not being the named id itself.
  const byArea = new Map<string, { count: number; outside: boolean }>();
  for (const file of verdict.files) {
    const group = byArea.get(file.area) ?? { count: 0, outside: false };
    byArea.set(file.area, {
      count: group.count + 1,
      outside: group.outside || file.status === 'out-of-scope',
    });
  }
  const parts = [...byArea.entries()]
    .toSorted((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([area, { count, outside }]) => {
      const flag = outside ? ' — which this CR did not name' : '';
      return `${String(count)} ${count === 1 ? 'file' : 'files'} in \`${area}\`${flag}`;
    });
  return `${parts.join(', ')}.`;
}
