// The coder creates the change request's new functional areas (_plans/mvp-rework/15-functional-
// domain-gates.md, "The coder"): in the phase whose `createsFunctionalAreas` names them, in the same
// commits as the code, with a tool — never by hand. Two tools on the developer's server:
//
//   write_functional_area        a new or amended entry of the CR's list, written into the code map
//                                by the one writer (`promote-map.ts`): the central list and the
//                                folder's pointer policy, the older format's folder policy, or — on
//                                a repository with no map — a new central list (Open decision 3 as
//                                amended). Idempotent: an id the map already defines is not written
//                                again.
//   add_touched_functional_area  a forced reach (a shared type, a caller, a test) into a declared
//                                functional area the list does not name: one `touched` entry with
//                                its reason, the list's next revision (`revisedBy: developer`).
//   settle_functional_area       an existing entry no code lands in — the final review's
//                                `functional_area_listed_unused` (functional-area-unused-entry-
//                                fixable 1.1): kept with its `unusedReason`, or dropped with why,
//                                the list's next revision (`revisedBy: developer`). A new or
//                                amended entry is the design's: `needsDesignChange` is the way out.
//
// The writer is shared with the Null developer's `nullPrepare`, so the hermetic pipeline proves the
// tool's path.

/* eslint-disable security/detect-non-literal-fs-filename -- every path is a map file under the worktree */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  type CompiledAreaIndex,
  type CrFunctionalAreaEntry,
  type FunctionalAreaRevisedBy,
  functionalAreaRevisedBySchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import type { SessionToolDefinition } from '../../../../agent-execution/core/ports/session-tools.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { offListPaths } from '../../../../governance/core/code-map-driven-governance/functional-area-check.js';
import { definitionsOf } from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import { knownAreaIds } from '../../../../governance/core/code-map-driven-governance/labels.js';
import { promoteMapProposals } from '../../../../governance/core/code-map-driven-governance/promote-map.js';
import { getLogger } from '../../../../logger.js';
import { isAbsence } from '../../../../shared/core/domain/absent-on.js';
import { reviseFunctionalAreaList, toMapProposal } from '../../domain/functional-area-list.js';
import { findFunctionalAreaListStore } from '../../ports/FunctionalAreaListStore.port.js';
import type { ContractToolsInput } from '../../structured-contract/index.js';

import { readCrAreaFacts } from './cr-area-facts.js';
import { developerLevel } from './level.js';

// Who the list's revisions written here are by: the developer's level's doer, by its declaration
// (plan-review-on-the-shared-doer-reviewer-base 6.3) — a reviser the list's schema names, or the
// module fails to load.
const REVISED_BY_DEVELOPER: FunctionalAreaRevisedBy = functionalAreaRevisedBySchema.parse(
  developerLevel.doer,
);

export const WRITE_FUNCTIONAL_AREA = 'write_functional_area';
export const ADD_TOUCHED_FUNCTIONAL_AREA = 'add_touched_functional_area';
export const SETTLE_FUNCTIONAL_AREA = 'settle_functional_area';

export const writeFunctionalAreaInputSchema = z.object({
  functionalAreaId: z
    .string()
    .min(1)
    .max(64)
    .describe('A new or amended functional area on the change request’s functional area list.'),
});

export const addTouchedFunctionalAreaInputSchema = z.object({
  functionalAreaId: z
    .string()
    .min(1)
    .max(64)
    .describe('A functional area the code map declares, which this change reaches into.'),
  reason: z
    .string()
    .min(1)
    .max(600)
    .describe('Why the change has to reach there — the shared type, the caller, the test.'),
});

export const settleFunctionalAreaInputSchema = z.object({
  functionalAreaId: z
    .string()
    .min(1)
    .max(64)
    .describe(
      'An existing functional area on the change request’s list that no changed code lands in.',
    ),
  unusedReason: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe('Keep the entry: why it is on the list though no changed code file lands in it.'),
  dropReason: z
    .string()
    .min(1)
    .max(600)
    .optional()
    .describe('Take the entry off the list: why the change does not belong there.'),
});

// Exactly one of the two.
export type Settlement = { unusedReason: string } | { dropReason: string };

export interface WrittenFunctionalArea {
  // The map files written, repo-root-relative; empty when the map already had it.
  written: string[];
  already: boolean;
  warnings: string[];
}

/**
 * One new or amended entry of the list, written into the worktree's code map by the map's one
 * writer. A `new` id the map already defines is not written again (`already`). Throws when the
 * writer could write nothing it was asked to: a refusal the coder must read.
 */
export async function writeFunctionalArea(input: {
  worktreePath: string;
  crNumber: number;
  entry: CrFunctionalAreaEntry;
}): Promise<WrittenFunctionalArea> {
  const proposal = toMapProposal(input.entry);
  if (proposal === null) {
    throw new Error(
      `${input.entry.functionalAreaId} is an existing functional area on the list: there is nothing to write. Only a new or amended entry is written.`,
    );
  }
  const index = await compileAreaIndex(input.worktreePath);
  const defined = new Set(definitionsOf(index).map((definition) => definition.id));
  if (input.entry.status === 'new' && defined.has(input.entry.functionalAreaId)) {
    return { written: [], already: true, warnings: [] };
  }
  const result = await promoteMapProposals({
    crNumber: input.crNumber,
    proposals: [proposal],
    index,
    readFile: (relativePath) =>
      readFile(path.join(input.worktreePath, relativePath), 'utf8').catch((error: unknown) => {
        // Read as absent either way, as before: a map file not there yet is debug, one that is
        // there and could not be read a warning — the writer then starts it afresh.
        if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
          getLogger().debug({ path: relativePath }, 'developer.functional_area.map_file_absent');
        } else {
          getLogger().warn(
            { path: relativePath, err: error },
            'developer.functional_area.map_file_unread',
          );
        }
        return null;
      }),
    startList: true,
  });
  if (result.artifacts.length === 0) {
    throw new Error(
      `${input.entry.functionalAreaId} could not be written into the code map: ${result.warnings.join('; ') || 'the writer wrote nothing'}.`,
    );
  }
  for (const artifact of result.artifacts) {
    const target = path.join(input.worktreePath, artifact.relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, artifact.content, 'utf8');
  }
  return {
    written: result.artifacts.map((artifact) => artifact.relativePath),
    already: false,
    warnings: result.warnings,
  };
}

/**
 * One `touched` entry appended to the CR's gated list, the list's next revision (`revisedBy:
 * developer`): `add_touched_functional_area`'s writer, shared with the Null developer's revise.
 * Null when the id is already on the list. Throws for an id the map (`known`) does not declare.
 */
export async function addTouchedFunctionalArea(input: {
  changeRequestId: string;
  activityRecordId: string;
  known: readonly string[];
  functionalAreaId: string;
  reason: string;
  // Padding's escape, for a reach no changed code file lands in: the Null revise's alone (the Null
  // pipeline writes no code); the tool never sets it.
  unusedReason?: string;
}): Promise<{ revision: number } | null> {
  const { functionalAreaId, known } = input;
  const entries = await gatedList(input.changeRequestId);
  if (entries.some((e) => e.functionalAreaId === functionalAreaId)) return null;
  if (!known.includes(functionalAreaId)) {
    throw new Error(
      `${functionalAreaId} is not a functional area the code map declares. Name one it does: ${known.join(', ') || 'it declares none'}.`,
    );
  }
  const store = findFunctionalAreaListStore();
  if (store === null) throw new Error('The functional area list cannot be written here.');
  const revision = await reviseFunctionalAreaList(store, {
    changeRequestId: input.changeRequestId,
    entries: [
      ...entries,
      {
        status: 'existing',
        functionalAreaId,
        role: 'touched',
        reason: input.reason,
        ...(input.unusedReason !== undefined && { unusedReason: input.unusedReason }),
      },
    ],
    revisedBy: REVISED_BY_DEVELOPER,
    activityRecordId: input.activityRecordId,
  });
  return { revision: revision.revision };
}

/**
 * An existing entry of the CR's gated list settled — kept with `unusedReason`, or dropped with its
 * reason — as the list's next revision (`revisedBy: developer`): `settle_functional_area`'s writer,
 * shared with the Null developer's final fix. Throws, with what to do instead, for an id not on the
 * list, a new or amended entry, a drop that leaves no primary entry, and a drop that turns a
 * changed code file off the list (`reach`: reads the map and the CR's changed paths; a drop needs it).
 */
export async function settleFunctionalArea(input: {
  changeRequestId: string;
  activityRecordId: string;
  functionalAreaId: string;
  settlement: Settlement;
  // Read only for a drop that passed the other refusals.
  reach?: () => Promise<{ index: CompiledAreaIndex; changed: readonly string[] }>;
}): Promise<{ revision: number; settled: 'kept' | 'dropped' }> {
  const { functionalAreaId, settlement } = input;
  const entries = await gatedList(input.changeRequestId);
  const entry = entries.find((e) => e.functionalAreaId === functionalAreaId);
  if (entry === undefined) {
    throw new Error(
      `${functionalAreaId} is not on the change request's functional area list. Its entries are: ${entries.map((e) => e.functionalAreaId).join(', ')}.`,
    );
  }
  if (entry.status !== 'existing') {
    throw new Error(
      `${functionalAreaId} is a ${entry.status === 'new' ? 'new' : 'amended'} functional area: the design owns it, so it is not settled here. Land its code in it, or — if it cannot be without changing the design — set needsDesignChange to the reason and submit.`,
    );
  }
  let next: CrFunctionalAreaEntry[];
  let dropped: { functionalAreaId: string; reason: string }[] = [];
  if ('unusedReason' in settlement) {
    next = entries.map((e) =>
      e.functionalAreaId === functionalAreaId ? { ...e, unusedReason: settlement.unusedReason } : e,
    );
  } else {
    next = entries.filter((e) => e.functionalAreaId !== functionalAreaId);
    if (!next.some((e) => e.role === 'primary')) {
      throw new Error(
        `Dropping ${functionalAreaId} would leave the list with no primary functional area. Keep it with an unusedReason instead.`,
      );
    }
    if (input.reach === undefined) {
      throw new Error('A drop needs the change request’s changed paths, which were not read.');
    }
    const reach = await input.reach();
    const offList = offListPaths(reach.index, next, reach.changed);
    if (offList.length > 0) {
      throw new Error(
        `Dropping ${functionalAreaId} would leave changed code outside the list: ${offList.join('; ')}. Keep it with an unusedReason instead.`,
      );
    }
    dropped = [{ functionalAreaId, reason: settlement.dropReason }];
  }
  const store = findFunctionalAreaListStore();
  if (store === null) throw new Error('The functional area list cannot be written here.');
  const revision = await reviseFunctionalAreaList(store, {
    changeRequestId: input.changeRequestId,
    entries: next,
    dropped,
    revisedBy: REVISED_BY_DEVELOPER,
    activityRecordId: input.activityRecordId,
  });
  return { revision: revision.revision, settled: dropped.length === 0 ? 'kept' : 'dropped' };
}

// The CR number a docs dir names (`…/CR-<n>-<slug>`); the writer stamps it in its file headers.
export function crNumberOfDocsDir(crDocsDir: string): number {
  const match = /CR-(\d+)-/.exec(path.basename(crDocsDir));
  return match === null ? 0 : Number(match[1]);
}

// The CR's list, gated (intake began it) — or the refusal a tool says.
async function gatedList(changeRequestId: string): Promise<CrFunctionalAreaEntry[]> {
  const list = await findFunctionalAreaListStore()?.current(changeRequestId);
  if (list?.gated !== true) {
    throw new Error(
      'This change request has no functional area list, so there is nothing to write: the code map is not yours to change here.',
    );
  }
  return list.entries;
}

export function functionalAreaTools(input: ContractToolsInput): SessionToolDefinition[] {
  return [
    {
      name: WRITE_FUNCTIONAL_AREA,
      description:
        "Write a new or amended functional area from the change request's functional area list into the code map — the central list `_rogo/functional-area-list.yaml` and the folder's `_rogo/policy.yaml` that points at it (or the older format's folder policy). Call it in the phase whose createsFunctionalAreas names it, never write a map file by hand, then list every file it reports in submit_file_changes fileChanges. Calling it again for one already written changes nothing.",
      inputSchema: writeFunctionalAreaInputSchema.shape,
      handler: async (raw) => {
        const { functionalAreaId } = writeFunctionalAreaInputSchema.parse(raw);
        const entries = await gatedList(input.changeRequestId);
        const entry = entries.find((e) => e.functionalAreaId === functionalAreaId);
        if (entry === undefined || entry.status === 'existing') {
          throw new Error(
            `${functionalAreaId} is not a new or amended functional area on the list. The ones to write are: ${
              entries
                .filter((e) => e.status !== 'existing')
                .map((e) => e.functionalAreaId)
                .join(', ') || 'none'
            }.`,
          );
        }
        const result = await writeFunctionalArea({
          worktreePath: input.worktreePath,
          crNumber: crNumberOfDocsDir(input.crDocsDir),
          entry,
        });
        return {
          functionalAreaId,
          written: result.written,
          ...(result.already && { already: 'the code map already defines it; nothing written' }),
          ...(result.warnings.length > 0 && { warnings: result.warnings }),
          next: 'List every written file in submit_file_changes fileChanges (create, or modify for the central list when it was there).',
        };
      },
    },
    {
      name: ADD_TOUCHED_FUNCTIONAL_AREA,
      description:
        "Record that this change has to reach into a declared functional area the change request's functional area list does not name — a shared type, a caller, a test — as a touched entry with the reason. Use it before submitting when the gate names such a reach, or move the change.",
      inputSchema: addTouchedFunctionalAreaInputSchema.shape,
      handler: async (raw) => {
        const { functionalAreaId, reason } = addTouchedFunctionalAreaInputSchema.parse(raw);
        const added = await addTouchedFunctionalArea({
          changeRequestId: input.changeRequestId,
          activityRecordId: input.activityRecordId,
          known: knownAreaIds(await compileAreaIndex(input.worktreePath)) ?? [],
          functionalAreaId,
          reason,
        });
        return added === null
          ? { functionalAreaId, recorded: 'already on the list' }
          : { functionalAreaId, recorded: 'touched', revision: added.revision };
      },
    },
    {
      name: SETTLE_FUNCTIONAL_AREA,
      description:
        "Settle an existing entry of the change request's functional area list that no changed code file lands in — what the final review's functional_area_listed_unused names: keep it with unusedReason (why it is listed anyway), or take it off with dropReason. Give exactly one. Editing areas.md, detailed-design.md or _rogo/functional-area-list.yaml does not settle it. A new or amended entry is the design's: set needsDesignChange instead.",
      inputSchema: settleFunctionalAreaInputSchema.shape,
      handler: async (raw) => {
        const { functionalAreaId, unusedReason, dropReason } =
          settleFunctionalAreaInputSchema.parse(raw);
        if ((unusedReason === undefined) === (dropReason === undefined)) {
          throw new Error(
            'Give exactly one of unusedReason (keep the entry, saying why) or dropReason (take it off the list).',
          );
        }
        const settled = await settleFunctionalArea({
          changeRequestId: input.changeRequestId,
          activityRecordId: input.activityRecordId,
          functionalAreaId,
          settlement:
            unusedReason === undefined ? { dropReason: dropReason ?? '' } : { unusedReason },
          reach: () =>
            readCrAreaFacts({
              changeRequestId: input.changeRequestId,
              worktreePath: input.worktreePath,
            }),
        });
        return { functionalAreaId, settled: settled.settled, revision: settled.revision };
      },
    },
  ];
}
