// A change request's merge conflicts with its target branch, as rows, and the queue Claude's
// proposals run from (_plans/merge-conflict-with-main.md 1.4). The executor's and the closer's
// seam (`core/pipeline/base-conflict/assert.ts`) opens one when its check finds the target does
// not merge into the CR; the api's proposer claims it and stores a proposal per conflict; a
// person decides each conflict; the merge resolves it. A newer check, a clean one or a filed
// redo supersedes it. Registered in both processes: the worker's executor writes, the api reads,
// proposes and resolves.

import type {
  BaseConflict,
  BaseConflictItem,
  BaseConflictWithCounts,
  BaseConflictWithItems,
  ConflictDecisionOutcome,
  ConflictProposal,
  NewBaseConflict,
  NewBaseConflictItem,
} from '../domain/base-conflict.js';

export interface ProposedConflict {
  readonly itemId: string;
  readonly proposal: ConflictProposal;
}

export interface ClaimOptions {
  // The clock the lease is read and written against; now by default.
  readonly now?: Date;
  // Only a merge conflict whose change request has stopped moving: parked (`blocked`) on it,
  // or ended. The api's proposer claims this way — Claude proposes for the merge conflict a CR
  // waits on, and an ended CR's is superseded without a run — and so never takes one while its
  // CR still runs (the next check may replace it any moment; the Prisma contract's rows are
  // such, and stay its own).
  readonly settledOnly?: boolean;
}

export interface IBaseConflicts {
  // The check found this merge conflict, refusing `recordId`. The CR's open one with the same
  // change request head and target sha — or the same redo request — is kept, with its
  // proposals and decisions, and gains the record id; otherwise the open one is superseded and
  // this one written with its items, its proposal `queued`, in the same write. A boundary check
  // has no activity attempt and passes null; its park names the conflict by sourceRef instead.
  // Returns the open
  // one either way.
  open(
    merge: NewBaseConflict,
    items: readonly NewBaseConflictItem[],
    recordId: string | null,
  ): Promise<BaseConflict>;
  // The CR's newest open merge conflict, with its counts; null when none is open.
  current(changeRequestId: string): Promise<BaseConflictWithCounts | null>;
  // One merge conflict, whatever its status, with its items in order.
  get(id: string): Promise<BaseConflictWithItems | null>;

  // The oldest open merge conflict whose proposal is `queued`, or `running` past its lease,
  // made `running` under `holder` until `now + leaseMs`; null when there is none.
  claimProposal(
    holder: string,
    leaseMs: number,
    options?: ClaimOptions,
  ): Promise<BaseConflictWithItems | null>;
  // While `holder` still holds it — open, `running`, under its name — its lease runs to
  // `now + leaseMs`. False when it does not: the lease ran out and another holder took it, or
  // the merge conflict was proposed, failed, queued again or superseded meanwhile.
  renewProposal(id: string, holder: string, leaseMs: number, now?: Date): Promise<boolean>;
  // While `holder` holds it: the proposals stored, its state `proposed`, the agent kept.
  storeProposals(
    id: string,
    holder: string,
    proposals: readonly ProposedConflict[],
    agentId: string | null,
  ): Promise<boolean>;
  // While `holder` holds it: `failed`, with the reason.
  failProposal(id: string, holder: string, error: string): Promise<boolean>;
  // Back to `queued`: from `running` while `holder` holds it (no slot was free), or with no
  // holder from `failed` (a person asks again).
  requeueProposal(id: string, holder: string | null): Promise<boolean>;
  // Every open merge conflict whose proposal is `running` under `holder`, back to `queued`
  // whatever its lease: the process that held it is gone — a process starting as `holder`
  // asks, and one api runs per hostname. How many.
  requeueHeldBy(holder: string): Promise<number>;

  // A person's decision on one conflict, while its merge conflict is open; a later one
  // replaces it. The item as it now stands; null when the item is unknown or the merge
  // conflict no longer open.
  decide(
    itemId: string,
    decision: { outcome: ConflictDecisionOutcome; text: string | null },
    by: string,
  ): Promise<BaseConflictItem | null>;
  // Its merge was written: `resolved`, while it is open and every conflict is decided.
  resolve(id: string, mergeSha: string, by: string): Promise<boolean>;
  // Every open merge conflict of the CR `superseded`; how many.
  supersedeOpen(changeRequestId: string): Promise<number>;
}

let _impl: IBaseConflicts | undefined;

export function registerBaseConflicts(impl: IBaseConflicts): void {
  _impl = impl;
}

export function getBaseConflicts(): IBaseConflicts {
  if (!_impl) {
    throw new Error('IBaseConflicts not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetBaseConflicts(): void {
  _impl = undefined;
}
