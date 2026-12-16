// IDecisionMemory over the CR store (_plans/one-cr-store.md, 9.6): the repository's decisions as
// the change request's branch sees them at its base — what its base had, and its own writes over
// it (`decisionSourcesAt`). The branch's base is the merge base of the branch and its target; the
// first read at a base not imported yet imports the repository's decision files there
// (`importDecisionsAt`), so a decision merged by another change request, or edited by a person on
// the target, is precedent from the first branch based on it. The worktree's `_rogo/decisions/`
// is the export (the exporter writes a change request's own decisions there); it is never read.
//
// Compiles per call, no cache: a CR branch writes into the store mid-run (a decision proposed by
// design-triage is readable by solution-design minutes later). Only the ancestry answers are
// remembered — they never change.
//
// All the judgement lives in `core/` — this adapter only supplies the reads.

import type { DecisionIndex, DecisionRecord, DecisionStatus } from '@rogo/api-schemas';

import { getChangeRequestService } from '../../../../change-requests/core/ports/ChangeRequestService.port.js';
import {
  getCrStore,
  type ICrDecisions,
} from '../../../../change-requests/core/ports/CrStore.port.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types/change-request.js';
import { getGitService, type IGitService } from '../../../../shared/core/ports/GitService.port.js';
import { compileDecisionSources } from '../../../core/design-decision-driven-governance/compile.js';
import {
  DEFAULT_DECISION_STATUS,
  filterByStatus,
  selectRelevant,
} from '../../../core/design-decision-driven-governance/relevance.js';
import {
  type DecisionGit,
  decisionSourcesAt,
  importDecisionsAt,
  LandedAncestry,
} from '../../../core/design-decision-driven-governance/store-view.js';
import type {
  DecisionQuery,
  DecisionScope,
  IDecisionMemory,
} from '../../../core/ports/DecisionMemory.port.js';
import { getGovernanceLog } from '../../../core/ports/GovernanceLog.port.js';

export interface DecisionMemoryDeps {
  readonly decisions: () => ICrDecisions;
  readonly changeRequests: () => { findById(id: string): Promise<ChangeRequest | null> };
  readonly git: () => DecisionGit & Pick<IGitService, 'headSha'>;
}

const DEFAULT_DEPS: DecisionMemoryDeps = {
  decisions: () => getCrStore().decisions,
  changeRequests: getChangeRequestService,
  git: getGitService,
};

export class WorktreeDecisionMemory implements IDecisionMemory {
  private readonly deps: DecisionMemoryDeps;
  private readonly ancestries = new Map<string, LandedAncestry>();

  constructor(deps: Partial<DecisionMemoryDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  async relevant(scope: DecisionScope, query: DecisionQuery): Promise<DecisionRecord[]> {
    const { decisions } = await this.index(scope);
    return selectRelevant(decisions, query);
  }

  // No status filter: a superseded decision is still a decision the audit
  // trail can point at by id.
  async byId(scope: DecisionScope, id: string): Promise<DecisionRecord | null> {
    const { decisions } = await this.index(scope);
    return decisions.find((decision) => decision.id === id) ?? null;
  }

  async allIds(scope: DecisionScope, status?: DecisionStatus[]): Promise<string[]> {
    const { decisions } = await this.index(scope);
    return filterByStatus(decisions, status ?? DEFAULT_DECISION_STATUS).map(
      (decision) => decision.id,
    );
  }

  async index(scope: DecisionScope): Promise<DecisionIndex> {
    const cr = await this.deps.changeRequests().findById(scope.changeRequestId);
    if (cr === null) return compileDecisionSources([]);
    const git = this.deps.git();
    const store = this.deps.decisions();
    const ancestry = this.ancestryOf(cr.repositoryId);
    const base = await baseOf(git, cr);
    if (base === null) {
      getGovernanceLog().warn({ changeRequestId: cr.id }, 'decisions.base_unknown');
    } else {
      await importDecisionsAt({ decisions: store, git, ancestry }, cr.repositoryId, base);
    }
    const revisions = await store.revisions(cr.repositoryId);
    const visible =
      base === null
        ? () => false
        : await ancestry.resolve(
            base,
            revisions.flatMap((one) => (one.landedSha === null ? [] : [one.landedSha])),
          );
    return compileDecisionSources(
      decisionSourcesAt(revisions, { changeRequestId: cr.id, landedVisible: visible }),
    );
  }

  private ancestryOf(repositoryId: string): LandedAncestry {
    let ancestry = this.ancestries.get(repositoryId);
    if (ancestry === undefined) {
      ancestry = new LandedAncestry(this.deps.git(), repositoryId);
      this.ancestries.set(repositoryId, ancestry);
    }
    return ancestry;
  }
}

// The commit the change request's branch is built on: its merge base with the target (origin's
// copy first, as the merge gate reads it), else the base its start recorded, else — a change
// request with no branch yet — the target's head.
async function baseOf(
  git: DecisionGit & Pick<IGitService, 'headSha'>,
  cr: ChangeRequest,
): Promise<string | null> {
  const branch = cr.featureBranchName;
  if (branch !== null) {
    const merged =
      (await git.mergeBase(cr.repositoryId, `origin/${cr.targetBranch}`, branch)) ??
      (await git.mergeBase(cr.repositoryId, cr.targetBranch, branch));
    if (merged !== null) return merged;
  }
  if (cr.baseSha != null) return cr.baseSha;
  return (
    (await git.headSha(cr.repositoryId, `origin/${cr.targetBranch}`)) ??
    (await git.headSha(cr.repositoryId, cr.targetBranch))
  );
}
