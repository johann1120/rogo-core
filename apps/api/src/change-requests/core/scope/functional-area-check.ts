// The CR functional area list against what the change wrote (15-functional-domain-gates). Two
// callers: `phase_committer` after a phase's commit, and a change-request-scope developer fix
// (final-review-sends-fixes-to-developer 2.4) after its own commit — so the final review always
// judges the newest check.

/* eslint-disable security/detect-non-literal-fs-filename -- worktree-relative map files */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type { FunctionalAreaCheck } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';
import {
  compileAreaIndex,
  compileAreaIndexFromFiles,
  listRepoFiles,
} from '../../../governance/core/code-map-driven-governance/area-map.js';
import {
  checkFunctionalAreas,
  mapLintOf,
} from '../../../governance/core/code-map-driven-governance/functional-area-check.js';
import {
  readToolingFiles,
  toolingFindings,
} from '../../../governance/core/code-map-driven-governance/tooling-exclusion.js';
import { getLogger } from '../../../logger.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { acceptedPlanOf } from '../activities/accepted-plan.js';
import { planPhaseAt } from '../activities/phase-planner/render.js';
import { changedFilesFromDiff } from '../domain/cross-phase-oracle.js';
import { currentFunctionalAreaList } from '../domain/functional-area-list.js';
import { LEVEL_REGISTRY } from '../levels/registry.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { CurrentFunctionalAreaList } from '../ports/FunctionalAreaListStore.port.js';
import { getPlanFileStore } from '../ports/PlanFileStore.port.js';
import { type ChangeTreeFacts, changeBaseOf } from './change-tree-facts.js';

export type AreaCheckOutcome =
  | { kind: 'skipped' }
  | { kind: 'checked'; check: FunctionalAreaCheck }
  | { kind: 'failed'; reason: string };

// The CR's own change (`GitService.diff`: the worktree against the merge base with
// `origin/<target>`), or null when it could not be read — every reader says so in its own words.
export async function readCrDiff(
  context: Pick<AgentContext, 'repositoryId' | 'changeRequestId'>,
  git: IGitService,
  targetBranch: string,
): Promise<string | null> {
  return git
    .diff(context.repositoryId, context.changeRequestId, targetBranch)
    .catch((error: unknown) => {
      getLogger().warn({ err: error, targetBranch }, 'phase_committer.diff_failed');
      return null;
    });
}

// Only on a CR the list gates (intake began it); a CR from before 15 is not checked. `diff` is
// the CR's own change (`readCrDiff`). Outside a phase nothing is planned to create an area, so
// `phaseCreates` is empty.
// What the check reads of the run.
export type AreaCheckRun = Pick<
  AgentContext,
  | 'worktreePath'
  | 'repositoryId'
  | 'phase'
  | 'crDocsDir'
  | 'changeRequestId'
  | 'upstreamRead'
  | 'completionInput'
>;

export async function computeFunctionalAreaCheck(
  context: AreaCheckRun,
  git: IGitService,
  cr: { id: string; targetBranch: string },
  featureBranch: string,
  diff: string | null,
  prepared?: {
    readonly treeFacts: ChangeTreeFacts;
    readonly phaseCreates: readonly string[];
    readonly list: CurrentFunctionalAreaList | null;
  },
): Promise<AreaCheckOutcome> {
  try {
    const list = prepared === undefined ? await currentFunctionalAreaList(cr.id) : prepared.list;
    if (list?.gated !== true) return { kind: 'skipped' };
    if (diff === null && prepared === undefined)
      return { kind: 'failed', reason: 'the change request diff could not be read' };
    const index = prepared?.treeFacts.index ?? (await compileAreaIndex(context.worktreePath));
    // The target as origin has it (the ref the CR's diff is taken against), else the local branch.
    const base = prepared?.treeFacts.baseSha ?? (await areaBaseOf(context, git, cr, featureBranch));
    if (base === null) return { kind: 'failed', reason: 'the merge base could not be found' };
    const basePaths =
      prepared?.treeFacts.basePaths ?? (await git.listFilesAtSha(context.repositoryId, base, ''));
    const readBase = (relPath: string) => git.readFileAtSha(context.repositoryId, base, relPath);
    const baseIndex =
      prepared?.treeFacts.baseIndex ?? (await compileAreaIndexFromFiles(basePaths, readBase));
    const readWorktree = (relPath: string) =>
      readFile(path.join(context.worktreePath, relPath), 'utf8').catch((error: unknown) => {
        // Not there: no such map file. Anything else reads as absent too, as it always has.
        if (!isAbsence(error, ['ENOENT', 'ENOTDIR']))
          getLogger().warn({ err: error, path: relPath }, 'phase_committer.read_worktree_failed');
        return null;
      });
    const check = checkFunctionalAreas({
      list: list.entries,
      index,
      baseIndex,
      changed: prepared?.treeFacts.changed ?? changedFilesFromDiff(diff ?? ''),
      phaseCreates: prepared?.phaseCreates ?? (await phaseCreatesOf(context)),
      lint: {
        worktree: mapLintOf(
          index,
          await listRepoFiles(context.worktreePath),
          toolingFindings(await readToolingFiles(readWorktree)),
        ),
        base: mapLintOf(baseIndex, basePaths, toolingFindings(await readToolingFiles(readBase))),
      },
    });
    getLogger().info(
      {
        phase: check.phase.map((f) => f.rule),
        beforePr: check.beforePr.map((f) => f.rule),
      },
      'agent.phase.functional_area_check',
    );
    return { kind: 'checked', check };
  } catch (error) {
    // Fails the step (fails closed); the reason carries the message, this line the error.
    getLogger().warn({ err: error }, 'phase_committer.functional_area_check.failed');
    return { kind: 'failed', reason: errorMessage(error) };
  }
}

async function areaBaseOf(
  context: AreaCheckRun,
  git: IGitService,
  cr: { id: string; targetBranch: string },
  featureBranch: string,
): Promise<string | null> {
  if (context.completionInput !== undefined) {
    const current = await getChangeRequestService().findById(cr.id);
    if (current === null)
      throw new Error('The change request base is unavailable for the code-map check');
    return changeBaseOf(current, git);
  }
  return (
    (await git.mergeBase(context.repositoryId, `origin/${cr.targetBranch}`, featureBranch)) ??
    (await git.mergeBase(context.repositoryId, cr.targetBranch, featureBranch))
  );
}

// What this phase's entry in the plan file creates; empty for none, and outside a phase.
async function phaseCreatesOf(context: AreaCheckRun): Promise<string[]> {
  const phaseNumber = context.phase?.phaseNumber;
  if (phaseNumber === undefined) return [];
  if (context.completionInput !== undefined) {
    if (context.upstreamRead === undefined)
      throw new Error('The accepted planner input is unavailable for the code-map check');
    const producer = LEVEL_REGISTRY.level(context.completionInput.level).doer;
    const source = context.upstreamRead.deliveries.get(producer);
    if (source === undefined)
      throw new Error('The accepted phase delivery is unavailable for the code-map check');
    const accepted = acceptedPlanOf(context.upstreamRead, source);
    const phase = planPhaseAt(accepted.plan, phaseNumber);
    if (phase === null) throw new Error('The accepted planner input has no current phase');
    return phase.createsFunctionalAreas ?? [];
  }
  return legacyPhaseCreatesOf(context, phaseNumber);
}

// Frozen rows before the completion capability keep their historical plan/progress lookup.
async function legacyPhaseCreatesOf(context: AreaCheckRun, phaseNumber: number): Promise<string[]> {
  const plan = await getPlanFileStore().read(
    context.worktreePath,
    context.crDocsDir,
    context.changeRequestId,
  );
  return plan?.phases[phaseNumber - 1]?.createsFunctionalAreas ?? [];
}
