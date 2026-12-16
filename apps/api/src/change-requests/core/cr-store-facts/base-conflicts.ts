// The merge conflicts through the CR store (one-cr-store 6.4): `IBaseConflicts`, the port the
// executor's and the closer's seam, the api's proposer and a person's decisions use, kept as it
// was, over `doc.baseConflicts` (each merge conflict with its conflicts, `base_conflict_items`, in
// order). Every proposal and decision write is the rule's guarded move, so a lease that expired, a
// superseded merge conflict or a second process never writes over another's; one open merge
// conflict per change request and the redo it names are the rule's too.
//
// The proposal queue spans change requests: the index finds the change requests with an open merge
// conflict (`holding('baseConflicts', { status: 'open' })`), a settled-only claim only among those
// parked or ended, and the claim itself checks that status again under the change request's lock
// (`ICrCheckpointWrites`), so a change request that moved on after the selection is never claimed.

import { randomUUID } from 'node:crypto';

import type { CrViewBaseConflict, CrViewBaseConflictItem } from '@rogo/api-schemas';

import {
  type BaseConflict,
  type BaseConflictItem,
  type BaseConflictWithCounts,
  type BaseConflictWithItems,
  type ConflictDecisionOutcome,
  countsOf,
  type FileConflictWhy,
  type NewBaseConflict,
  type NewBaseConflictItem,
  SETTLED_CR_STATUSES,
  sameMergeConflict,
} from '../domain/base-conflict.js';
import {
  baseConflictClaimable,
  baseConflictRequeueable,
} from '../domain/cr-store/apply-records.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import type {
  ClaimOptions,
  IBaseConflicts,
  ProposedConflict,
} from '../ports/BaseConflicts.port.js';
import type { ICrCheckpointWrites } from '../ports/CrCheckpointWrites.port.js';
import type { CrRead, ICrStore } from '../ports/CrStore.port.js';
import { dateOf, readOwner, writeThroughStore } from './write.js';

const ERROR_MAX = 2000;
// How many claimable merge conflicts one claim tries before it gives up to another process.
const CLAIM_CANDIDATES = 5;

type OpenedConflict = Extract<CrChange, { kind: 'baseConflictOpened' }>['conflict'];

// A merge conflict of a document as the port's row.
export function baseConflictOf(crId: string, conflict: CrViewBaseConflict): BaseConflict {
  return {
    id: conflict.id,
    changeRequestId: crId,
    source: conflict.source,
    redoRequestId: conflict.redoRequestId,
    activityType: conflict.activityType,
    targetBranch: conflict.targetBranch,
    targetSha: conflict.targetSha,
    oursSha: conflict.oursSha,
    commits: conflict.commits.map((commit) => ({ sha: commit.sha, subject: commit.subject })),
    commitsTotal: conflict.commitsTotal,
    files: [...conflict.files],
    recordIds: [...conflict.recordIds],
    status: conflict.status,
    proposalState: conflict.proposalState,
    proposalError: conflict.proposalError,
    leaseHolder: conflict.leaseHolder,
    leaseExpiresAt: dateOf(conflict.leaseExpiresAt),
    proposedBy: conflict.proposedBy,
    resolvedBy: conflict.resolvedBy,
    resolvedAt: dateOf(conflict.resolvedAt),
    mergeSha: conflict.mergeSha,
    createdAt: new Date(conflict.createdAt),
    updatedAt: new Date(conflict.updatedAt),
  };
}

export function baseConflictItemOf(
  conflictId: string,
  item: CrViewBaseConflictItem,
): BaseConflictItem {
  return {
    id: item.id,
    baseConflictId: conflictId,
    path: item.path,
    ordinal: item.ordinal,
    kind: item.kind,
    why: item.why as FileConflictWhy | null,
    leftPath: item.leftPath,
    rightPath: item.rightPath,
    left: item.left,
    right: item.right,
    base: item.base,
    contextBefore: item.contextBefore,
    contextAfter: item.contextAfter,
    startLine: item.startLine,
    proposal:
      item.proposal === null
        ? null
        : { choice: item.proposal.choice, text: item.proposal.text, why: [...item.proposal.why] },
    decision:
      item.decision === null
        ? null
        : {
            outcome: item.decision.outcome,
            text: item.decision.text,
            by: item.decision.by,
            at: new Date(item.decision.at),
          },
  };
}

function itemsOf(conflict: CrViewBaseConflict): BaseConflictItem[] {
  return conflict.items
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .map((item) => baseConflictItemOf(conflict.id, item));
}

function withItemsOf(crId: string, conflict: CrViewBaseConflict): BaseConflictWithItems {
  return { ...baseConflictOf(crId, conflict), items: itemsOf(conflict) };
}

// The change request's open merge conflicts, newest first.
function openOf(read: CrRead): CrViewBaseConflict[] {
  return (read.view.baseConflicts ?? [])
    .filter((conflict) => conflict.status === 'open')
    .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export interface CrStoreBaseConflictsDeps {
  readonly store: () => ICrStore;
  readonly checkpoints: ICrCheckpointWrites;
  // Strictly later per write, so "newest" and "oldest" never tie.
  readonly now?: () => Date;
}

export class CrStoreBaseConflicts implements IBaseConflicts {
  private readonly store: () => ICrStore;
  private last = 0;

  constructor(private readonly deps: CrStoreBaseConflictsDeps) {
    this.store = deps.store;
  }

  private now(): Date {
    if (this.deps.now !== undefined) return this.deps.now();
    this.last = Math.max(Date.now(), this.last + 1);
    return new Date(this.last);
  }

  private async owner(
    probe: Readonly<Record<string, unknown>>,
    find: (conflict: CrViewBaseConflict) => boolean,
  ): Promise<{ crId: string; conflict: CrViewBaseConflict } | null> {
    const store = this.store();
    const owned = await readOwner(
      store,
      await store.index.holding('baseConflicts', probe, { limit: 1 }),
    );
    const conflict = owned?.read.view.baseConflicts?.find((one) => find(one));
    return owned === null || conflict === undefined ? null : { crId: owned.crId, conflict };
  }

  private byId(id: string) {
    return this.owner({ id }, (conflict) => conflict.id === id);
  }

  // One guarded change on one merge conflict, when `eligible` holds on the document read.
  private async move(
    id: string,
    eligible: (conflict: CrViewBaseConflict) => boolean,
    change: (conflict: CrViewBaseConflict) => CrChange,
    name: string,
  ): Promise<{ crId: string; read: CrRead } | null> {
    const owned = await this.byId(id);
    if (owned === null) return null;
    const written = await writeThroughStore(this.store(), owned.crId, (read) => {
      const conflict = read.view.baseConflicts?.find((one) => one.id === id);
      if (conflict === undefined || !eligible(conflict)) return null;
      return { change: change(conflict), opId: `base-conflict:${id}:${name}` };
    });
    return written.applied && written.read !== null
      ? { crId: owned.crId, read: written.read }
      : null;
  }

  async open(
    merge: NewBaseConflict,
    items: readonly NewBaseConflictItem[],
    recordId: string | null,
  ): Promise<BaseConflict> {
    const crId = merge.changeRequestId;
    const at = this.now().toISOString();
    const opened: OpenedConflict = {
      id: randomUUID(),
      recordIds: recordId === null ? [] : [recordId],
      source: merge.source,
      redoRequestId: merge.redoRequestId,
      activityType: merge.activityType,
      targetBranch: merge.targetBranch,
      targetSha: merge.targetSha,
      oursSha: merge.oursSha,
      commits: merge.commits.map((commit) => ({ sha: commit.sha, subject: commit.subject })),
      commitsTotal: merge.commitsTotal,
      files: [...merge.files],
      status: 'open',
      proposalState: 'queued',
      proposalError: null,
      leaseHolder: null,
      leaseExpiresAt: null,
      proposedBy: null,
      resolvedBy: null,
      resolvedAt: null,
      mergeSha: null,
      createdAt: at,
      updatedAt: at,
      items: items.map((item) => ({
        id: randomUUID(),
        path: item.path,
        ordinal: item.ordinal,
        kind: item.kind,
        why: item.why,
        leftPath: item.leftPath,
        rightPath: item.rightPath,
        left: item.left,
        right: item.right,
        base: item.base,
        contextBefore: item.contextBefore,
        contextAfter: item.contextAfter,
        startLine: item.startLine,
        proposal: null,
        decision: null,
        createdAt: at,
        updatedAt: at,
      })),
    };
    let kept: string = opened.id;
    const written = await writeThroughStore(this.store(), crId, (read) => {
      const same = openOf(read).find((conflict) => sameMergeConflict(conflict, merge));
      if (same === undefined) {
        kept = opened.id;
        return {
          change: { kind: 'baseConflictOpened', conflict: opened, at },
          opId: `base-conflict:${opened.id}:opened`,
        };
      }
      kept = same.id;
      if (recordId === null || same.recordIds.includes(recordId)) return null;
      return {
        change: { kind: 'baseConflictRecordAdded', conflictId: same.id, recordId, at },
        opId: `base-conflict:${same.id}:record:${recordId}`,
      };
    });
    const conflict = written.read?.view.baseConflicts?.find((one) => one.id === kept);
    if (conflict === undefined) throw new Error(`ChangeRequest ${crId} not found`);
    return baseConflictOf(crId, conflict);
  }

  async current(changeRequestId: string): Promise<BaseConflictWithCounts | null> {
    const read = await this.store().read(changeRequestId);
    const conflict = read === null ? undefined : openOf(read)[0];
    if (conflict === undefined) return null;
    return {
      ...baseConflictOf(changeRequestId, conflict),
      counts: countsOf(conflict.files, itemsOf(conflict)),
    };
  }

  async get(id: string): Promise<BaseConflictWithItems | null> {
    const owned = await this.byId(id);
    return owned === null ? null : withItemsOf(owned.crId, owned.conflict);
  }

  async claimProposal(
    holder: string,
    leaseMs: number,
    options: ClaimOptions = {},
  ): Promise<BaseConflictWithItems | null> {
    const now = options.now ?? new Date();
    const at = now.toISOString();
    const leaseExpiresAt = new Date(now.getTime() + leaseMs).toISOString();
    const settledOnly = options.settledOnly === true;
    const store = this.store();
    const crIds = await store.index.holding('baseConflicts', { status: 'open' });
    const reads = await Promise.all(
      crIds.map(async (crId) => ({ crId, read: await store.read(crId) })),
    );
    const candidates = reads
      .flatMap(({ crId, read }) =>
        (read?.view.baseConflicts ?? [])
          .filter((conflict) => baseConflictClaimable(conflict, at))
          .map((conflict) => ({ crId, conflict })),
      )
      .toSorted((a, b) => Date.parse(a.conflict.createdAt) - Date.parse(b.conflict.createdAt));
    // A settled-only claim learns which are settled only under each one's lock.
    const tried = settledOnly ? candidates : candidates.slice(0, CLAIM_CANDIDATES);
    for (const { crId, conflict } of tried) {
      const claim = (read: CrRead): CrChange | null => {
        const current = read.view.baseConflicts?.find((one) => one.id === conflict.id);
        if (current === undefined || !baseConflictClaimable(current, at)) return null;
        return {
          kind: 'baseConflictClaimed',
          conflictId: conflict.id,
          holder,
          leaseExpiresAt,
          at,
        };
      };
      const applied = settledOnly
        ? await this.deps.checkpoints.apply(
            crId,
            `base-conflict:${conflict.id}:claim:${randomUUID()}`,
            (read, checkpoint) =>
              checkpoint.projection !== null &&
              SETTLED_CR_STATUSES.includes(checkpoint.projection.status)
                ? claim(read)
                : null,
          )
        : await this.claimUnfenced(crId, conflict.id, claim);
      const claimed = applied?.view.baseConflicts?.find((one) => one.id === conflict.id);
      if (claimed?.proposalState === 'running' && claimed.leaseHolder === holder) {
        return withItemsOf(crId, claimed);
      }
    }
    return null;
  }

  // A claim with no checkpoint to hold: through the store's own fence.
  private async claimUnfenced(
    crId: string,
    conflictId: string,
    claim: (read: CrRead) => CrChange | null,
  ): Promise<CrRead | null> {
    const written = await writeThroughStore(this.store(), crId, (read) => {
      const change = claim(read);
      return change === null ? null : { change, opId: `base-conflict:${conflictId}:claim` };
    });
    return written.read;
  }

  async renewProposal(
    id: string,
    holder: string,
    leaseMs: number,
    now: Date = new Date(),
  ): Promise<boolean> {
    const moved = await this.move(
      id,
      (conflict) =>
        conflict.status === 'open' &&
        conflict.proposalState === 'running' &&
        conflict.leaseHolder === holder,
      () => ({
        kind: 'baseConflictLeaseRenewed',
        conflictId: id,
        holder,
        leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
        at: this.now().toISOString(),
      }),
      'renew',
    );
    return moved !== null;
  }

  async storeProposals(
    id: string,
    holder: string,
    proposals: readonly ProposedConflict[],
    agentId: string | null,
  ): Promise<boolean> {
    const moved = await this.move(
      id,
      (conflict) => conflict.proposalState === 'running' && conflict.leaseHolder === holder,
      () => ({
        kind: 'baseConflictProposed',
        conflictId: id,
        holder,
        agentId,
        proposals: proposals.map(({ itemId, proposal }) => ({
          itemId,
          proposal: { choice: proposal.choice, text: proposal.text, why: [...proposal.why] },
        })),
        at: this.now().toISOString(),
      }),
      'proposed',
    );
    return moved !== null;
  }

  async failProposal(id: string, holder: string, error: string): Promise<boolean> {
    const moved = await this.move(
      id,
      (conflict) => conflict.proposalState === 'running' && conflict.leaseHolder === holder,
      () => ({
        kind: 'baseConflictProposalFailed',
        conflictId: id,
        holder,
        error: error.slice(0, ERROR_MAX),
        at: this.now().toISOString(),
      }),
      'failed',
    );
    return moved !== null;
  }

  async requeueProposal(id: string, holder: string | null): Promise<boolean> {
    const moved = await this.move(
      id,
      (conflict) => baseConflictRequeueable(conflict, holder),
      () => ({
        kind: 'baseConflictRequeued',
        conflictIds: [id],
        holder,
        at: this.now().toISOString(),
      }),
      'requeued',
    );
    return moved !== null;
  }

  async requeueHeldBy(holder: string): Promise<number> {
    const store = this.store();
    const crIds = await store.index.holding('baseConflicts', {
      status: 'open',
      proposalState: 'running',
      leaseHolder: holder,
    });
    let count = 0;
    for (const crId of crIds) {
      let ids: string[] = [];
      const written = await writeThroughStore(store, crId, (read) => {
        ids = (read.view.baseConflicts ?? [])
          .filter(
            (conflict) => conflict.status === 'open' && baseConflictRequeueable(conflict, holder),
          )
          .map((conflict) => conflict.id);
        if (ids.length === 0) return null;
        return {
          change: {
            kind: 'baseConflictRequeued',
            conflictIds: ids,
            holder,
            at: this.now().toISOString(),
          },
          opId: `base-conflicts:requeue-held:${holder}`,
        };
      });
      if (written.applied) count += ids.length;
    }
    return count;
  }

  async decide(
    itemId: string,
    decision: { outcome: ConflictDecisionOutcome; text: string | null },
    by: string,
  ): Promise<BaseConflictItem | null> {
    const owned = await this.owner({ items: [{ id: itemId }] }, (conflict) =>
      conflict.items.some((item) => item.id === itemId),
    );
    if (owned === null) return null;
    const id = owned.conflict.id;
    const moved = await this.move(
      id,
      (conflict) => conflict.status === 'open',
      () => ({
        kind: 'baseConflictDecided',
        conflictId: id,
        itemId,
        decision: {
          outcome: decision.outcome,
          text: decision.text,
          by,
          at: this.now().toISOString(),
        },
      }),
      `decided:${itemId}`,
    );
    const item = moved?.read.view.baseConflicts
      ?.find((conflict) => conflict.id === id)
      ?.items.find((one) => one.id === itemId);
    return item === undefined ? null : baseConflictItemOf(id, item);
  }

  async resolve(id: string, mergeSha: string, by: string): Promise<boolean> {
    const moved = await this.move(
      id,
      (conflict) =>
        conflict.status === 'open' && conflict.items.every((item) => item.decision !== null),
      () => ({
        kind: 'baseConflictResolved',
        conflictId: id,
        mergeSha,
        by,
        at: this.now().toISOString(),
      }),
      'resolved',
    );
    return moved !== null;
  }

  async supersedeOpen(changeRequestId: string): Promise<number> {
    let ids: string[] = [];
    const written = await writeThroughStore(this.store(), changeRequestId, (read) => {
      ids = openOf(read).map((conflict) => conflict.id);
      if (ids.length === 0) return null;
      return {
        change: { kind: 'baseConflictsSuperseded', conflictIds: ids, at: this.now().toISOString() },
        opId: `base-conflicts:superseded`,
      };
    });
    return written.applied ? ids.length : 0;
  }
}
