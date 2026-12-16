// A proposal's merge before anyone decides it (model-step-tools 9.1): `preview_resolution` composes
// the files the proposal would merge to, `check_resolution` typechecks that merge in a look-only
// copy. The proposal is judged by the gate's own rules first (`mergeResolutionProblems`); each file
// is composed by the one composer the merge writer uses (`resolvedPaths`, `resolve.ts`) from the
// merge read again at the shas the merge conflict was found at, held to the stored conflicts
// (`sameConflicts`, as the writer holds them); the check runs on the run's own checks ledger
// (`runCheckOn`) in a copy that shares nothing with the worktree (`openLookOnlyCopy`). Nothing is
// written to the change request.

import type { SubmitMergeResolution } from '@rogo/api-schemas';

import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import type { BaseConflictItem, BaseConflictWithItems } from '../../domain/base-conflict.js';
import type { IVerificationRunner } from '../../ports/VerificationRunner.port.js';
import {
  type CheckRequestSources,
  resolveCheckRequest,
} from '../../verification/check-requests.js';
import {
  type CheckAnswer,
  type RunCheckLedger,
  runCheckOn,
} from '../../verification/check-runs.js';
import { sameConflicts } from './apply.js';
import { conflictKey, mergeResolutionGateContextOf, mergeResolutionProblems } from './contract.js';
import { itemsOf, type MarkerLabels } from './hunks.js';
import { resolvedPaths } from './resolve.js';
import type { ComposedFile, ComposedResolution, ProposedResolution } from './run-facts-port.js';

export type { ComposedResolution, ProposedResolution } from './run-facts-port.js';

/** A proposal the gate would refuse, or a merge that no longer leaves the stored conflicts. */
export class ResolutionRefused extends Error {
  override readonly name = 'ResolutionRefused';
}

type ComposeGit = Pick<IGitService, 'mergeConflicts' | 'readFileAtSha'>;

// What the merge writer is handed for one conflict: the proposal read as the decision a person
// approving it would make — `merged` is the approved text.
function decided(item: BaseConflictItem, proposal: ProposedResolution): BaseConflictItem {
  const outcome = proposal.choice === 'merged' ? 'approved' : proposal.choice;
  return {
    ...item,
    decision: {
      outcome,
      text: proposal.choice === 'merged' ? (proposal.text ?? '') : null,
      by: 'preview',
      at: new Date(0),
    },
  };
}

/**
 * The files `resolutions` merge to: refused, naming every problem, where the gate would refuse
 * them or the merge no longer leaves the conflicts stored.
 */
export async function composeResolution(input: {
  merge: BaseConflictWithItems;
  repositoryId: string;
  resolutions: readonly ProposedResolution[];
  git: ComposeGit;
}): Promise<ComposedResolution> {
  const { merge, git, repositoryId } = input;
  const payload: SubmitMergeResolution = {
    resolutions: input.resolutions.map((r) => ({
      conflictId: r.conflictId,
      choice: r.choice,
      ...(r.text !== undefined && { text: r.text }),
      why: [],
    })),
  };
  const problems = mergeResolutionProblems(payload, mergeResolutionGateContextOf(merge));
  if (problems.length > 0)
    throw new ResolutionRefused(
      [
        'The proposal would be refused; fix every line below:',
        ...problems.map((p) => `- ${p.reason}`),
      ].join('\n'),
    );
  const labels: MarkerLabels = { ours: merge.oursSha, theirs: merge.targetSha };
  const read = await git.mergeConflicts(repositoryId, merge.oursSha, merge.targetSha);
  if (read.clean || !sameConflicts(merge.items, itemsOf(read.files, labels)))
    throw new ResolutionRefused(
      'The merge no longer leaves the conflicts this merge conflict stores: nothing to compose.',
    );
  const byKey = new Map(input.resolutions.map((r) => [r.conflictId, r]));
  const items = merge.items.map((item) => {
    const proposal = byKey.get(conflictKey(item.ordinal));
    if (proposal === undefined)
      throw new ResolutionRefused(`${conflictKey(item.ordinal)} has no resolution.`);
    return decided(item, proposal);
  });
  const paths = resolvedPaths(read.files, items, labels);
  const files: ComposedFile[] = [];
  for (const entry of paths) {
    if ('content' in entry) files.push({ path: entry.path, content: entry.content });
    else if ('remove' in entry) files.push({ path: entry.path, content: null });
    else {
      const takes = entry.take === 'ours' ? 'right' : 'left';
      const sha = takes === 'right' ? merge.oursSha : merge.targetSha;
      files.push({
        path: entry.path,
        content: await git.readFileAtSha(repositoryId, sha, entry.path),
        takes,
      });
    }
  }
  return { leftSha: merge.targetSha, rightSha: merge.oursSha, paths, files };
}

export interface ResolutionCheckDeps {
  readonly git: ComposeGit &
    Pick<IGitService, 'openLookOnlyCopy' | 'removeLookOnlyCopy' | 'mergeInLookOnlyCopy'>;
  readonly runner: Pick<IVerificationRunner, 'verify'>;
  // The run's checks: `check_status` and `check_results` answer this check from it.
  readonly ledger: RunCheckLedger;
  // What the typecheck is resolved against: the repository's settings and scripts.
  readonly sources: CheckRequestSources;
  readonly newCopyId: () => string;
}

/**
 * The proposal's merge typechecked (`check_resolution`): composed, written into a fresh look-only
 * copy of the change request's worktree at the sha the conflict was found at, the repository's
 * typecheck run there (installing first: a copy carries no ignored files), the copy removed. In the
 * background past `waitMs`, answered as `run_check` answers.
 */
export async function checkResolution(
  input: {
    merge: BaseConflictWithItems;
    repositoryId: string;
    changeRequestId: string;
    resolutions: readonly ProposedResolution[];
    waitMs: number;
  },
  deps: ResolutionCheckDeps,
): Promise<CheckAnswer> {
  const composed = await composeResolution({ ...input, git: deps.git });
  const typecheck = await resolveCheckRequest({ check: 'typecheck' }, deps.sources);
  const resolved = {
    ...typecheck,
    label: `check_resolution ${typecheck.label}`,
    options: { ...typecheck.options, install: true },
  };
  return await runCheckOn(
    { ledger: deps.ledger, runner: deps.runner, changeRequestId: input.changeRequestId },
    resolved,
    async () => {
      const copy = await deps.git.openLookOnlyCopy(
        input.repositoryId,
        input.changeRequestId,
        deps.newCopyId(),
      );
      const close = () => deps.git.removeLookOnlyCopy(copy);
      try {
        const merged = await deps.git.mergeInLookOnlyCopy(
          copy,
          input.merge.oursSha,
          input.merge.targetSha,
          composed.paths,
        );
        if (!merged.merged) {
          await close();
          return {
            unavailable: `the merge left ${merged.conflicts.join(', ')} unmerged: the conflicts are not the ones stored`,
          };
        }
      } catch (error) {
        await close();
        throw error;
      }
      return { path: copy.path, close };
    },
    input.waitMs,
  );
}
