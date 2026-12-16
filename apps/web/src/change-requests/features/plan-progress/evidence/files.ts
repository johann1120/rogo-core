// Planned files ↔ developer `fileChanges` / commit `scopeVerdict`. The one
// kind with evidence finer than "phase completed": a file ticks the moment
// the developer's own record says it touched that path, while the phase is
// still running.

import type { ReleasePlanFile } from '@rogo/api-schemas';
import { countOf, isRogoRecord } from '@rogo/api-schemas/primitives';

import type { ItemGroup, ItemRow } from '../types';
import type { EvidenceContext } from './context';

export function planned(phasePlan: {
  readonly files: readonly ReleasePlanFile[];
}): ReleasePlanFile[] {
  return [...phasePlan.files];
}

export function evidence(file: ReleasePlanFile, ctx: EvidenceContext): ItemRow {
  const touched = ctx.developerFileChanges.find((c) => c.filePath === file.path);
  if (touched !== undefined) {
    return {
      id: file.path,
      label: file.path,
      path: file.path,
      op: touched.operation,
      isTest: touched.isTest,
      tick: 'done',
    };
  }
  if (ctx.phaseCompleted) {
    return {
      id: file.path,
      label: file.path,
      path: file.path,
      tick: 'warning',
      detail: 'planned, not touched',
    };
  }
  return { id: file.path, label: file.path, path: file.path, tick: 'pending' };
}

// Files touched but never named — from the developer's own record, or the
// commit's scope verdict. A warning tick with "not in plan": evidence the
// plan missed something, which is frequently correct (a shared type, a
// caller, a test the change forced) and always worth one glance.
//
// Rogo's own records (`isRogoRecord`) are left out: every phase commits
// `_rogo/change-requests/**` and `_rogo/decisions/**` alongside the code
// (assessment docs, phase plans, per-step trace files, decision memos), and
// the code map's files come from `write_functional_area`. They land in
// `scopeVerdict.files` as "out of scope" — pipeline records, not a developer
// touching something outside the plan — and listing them buries the one real
// line under dozens of rows. A PLANNED one (a `_rogo/policy.yaml` the plan
// names) still ticks through `evidence()` above; only this unplanned list
// drops them.
export function unplanned(
  ctx: EvidenceContext,
  plannedFiles: readonly ReleasePlanFile[],
): ItemRow[] {
  const plannedPaths = new Set(plannedFiles.map((f) => f.path));
  const extra = new Map<string, { op?: string; isTest?: boolean; outOfScope: boolean }>();
  for (const change of ctx.developerFileChanges) {
    if (
      !plannedPaths.has(change.filePath) &&
      !isRogoRecord(change.filePath) &&
      !extra.has(change.filePath)
    ) {
      extra.set(change.filePath, {
        op: change.operation,
        isTest: change.isTest,
        outOfScope: false,
      });
    }
  }
  for (const file of ctx.scopeVerdictFiles) {
    if (plannedPaths.has(file.path) || isRogoRecord(file.path)) continue;
    const known = extra.get(file.path);
    extra.set(file.path, { ...known, outOfScope: file.status === 'out-of-scope' });
  }
  return [...extra.entries()].map(([path, info]) => ({
    id: path,
    label: path,
    path,
    ...(info.op === undefined ? {} : { op: info.op }),
    ...(info.isTest === undefined ? {} : { isTest: info.isTest }),
    tick: 'warning',
    // The row the plan never named — it is flagged, never counted as work the
    // phase owed. `derive.ts` reads this flag: an unplanned row must not drag
    // `itemsDone of itemsPlanned` down on a phase that touched everything it
    // said it would.
    planned: false,
    detail: info.outOfScope ? 'not in plan · out-of-scope' : 'not in plan',
  }));
}

export function buildFilesGroup(
  phasePlan: { readonly files: readonly ReleasePlanFile[] },
  ctx: EvidenceContext,
): ItemGroup {
  const plannedFiles = planned(phasePlan);
  // The heading counts the rows it renders — planned plus unplanned. Counting
  // `plannedFiles.length` here made the group say "3 files" over five rows.
  const items = [...plannedFiles.map((f) => evidence(f, ctx)), ...unplanned(ctx, plannedFiles)];
  return {
    kind: 'files',
    title: countOf(items.length, 'file'),
    items,
  };
}
