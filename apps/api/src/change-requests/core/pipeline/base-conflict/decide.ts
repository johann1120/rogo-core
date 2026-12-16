// A person's side of a merge conflict (_plans/merge-conflict-with-main.md 4.1): the tool's read,
// a decision on one conflict, and Claude asked again after its proposal failed. Decisions are
// stored as they are made and can be changed until the merge (Open decision G); nothing here
// touches git — the merge is `apply.ts`'s alone.
//
// Every write names the merge conflict the page shows; one that is no longer the CR's open merge
// conflict is refused (`BaseConflictChangedError`), so a page that is behind never decides on a
// merge conflict a newer check replaced. Whoever may Resume the CR may decide (Open decision I):
// the routes guard nothing more, and a CR that has ended takes no decision.

import {
  type BaseConflictView,
  type ConflictDecisionOutcome,
  isTerminalCrStatus,
} from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../../organization/core/ports/OrgDirectory.port.js';
import { CrNotControllableError } from '../../../../shared/core/domain/errors.js';
import { baseConflictSummaryOf } from '../../../../shared/core/domain/problem.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import {
  type BaseConflictItem,
  type BaseConflictWithItems,
  countsOf,
} from '../../domain/base-conflict.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { getCrSnapshotService } from '../../ports/CrSnapshotService.port.js';

import { conflictKey, hasMarkerLine } from './contract.js';
import {
  BaseConflictChangedError,
  ConflictDecisionRefusedError,
  ConflictNotFoundError,
  ProposalNotFailedError,
} from './errors.js';

// The change request, when it exists; null for the route's 404.
async function crOf(changeRequestId: string): Promise<ChangeRequest | null> {
  return getChangeRequestService().findById(changeRequestId);
}

function controllable(cr: ChangeRequest): void {
  if (isTerminalCrStatus(cr.status)) throw new CrNotControllableError(cr.id, cr.status);
}

/** The CR's open merge conflict with its items, when it is the one named; else it changed. */
export async function openNamed(
  changeRequestId: string,
  baseConflictId: string,
): Promise<BaseConflictWithItems> {
  const conflicts = getBaseConflicts();
  const current = await conflicts.current(changeRequestId);
  if (current === null) {
    throw new BaseConflictChangedError(
      'This change request has no open merge conflict any more: it was merged or replaced. Read it again.',
    );
  }
  if (current.id !== baseConflictId) {
    throw new BaseConflictChangedError(
      'A newer check replaced this merge conflict with another one. Read it again.',
    );
  }
  const merge = await conflicts.get(current.id);
  if (merge === null)
    throw new BaseConflictChangedError('The merge conflict is gone. Read it again.');
  return merge;
}

/** Whether the change request is parked on this merge conflict now: its snapshot's park is it. */
export async function parkedOn(changeRequestId: string, baseConflictId: string): Promise<boolean> {
  const snapshot = await getCrSnapshotService().getSnapshot(changeRequestId, null);
  return snapshot?.problem?.conflict?.id === baseConflictId;
}

function itemView(item: BaseConflictItem): BaseConflictView['items'][number] {
  return {
    id: item.id,
    key: conflictKey(item.ordinal),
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
            at: item.decision.at.toISOString(),
          },
  };
}

/**
 * The tool's read: the CR's open merge conflict whole — every conflict with its sides, Claude's
 * proposal and the decision — whether the CR is parked on it, and the customer it belongs to.
 * Null when the CR has none open; undefined when there is no such CR.
 */
export async function readBaseConflictView(
  changeRequestId: string,
): Promise<BaseConflictView | null | undefined> {
  const cr = await crOf(changeRequestId);
  if (cr === null) return undefined;
  const conflicts = getBaseConflicts();
  const current = await conflicts.current(cr.id);
  if (current === null) return null;
  const merge = await conflicts.get(current.id);
  if (merge === null) return null;
  const [parked, customerId] = await Promise.all([
    parkedOn(cr.id, merge.id),
    getOrgDirectory().customerOfRepository(cr.repositoryId),
  ]);
  return {
    ...baseConflictSummaryOf({ ...merge, counts: countsOf(merge.files, merge.items) }),
    redoRequestId: merge.redoRequestId,
    parked,
    customerId,
    items: merge.items.map((item) => itemView(item)),
  };
}

export interface DecideConflictInput {
  changeRequestId: string;
  baseConflictId: string;
  itemId: string;
  outcome: ConflictDecisionOutcome;
  // A person's own text, for `edited`.
  text: string | null;
  // `actorId` of who decided.
  by: string;
}

// What Approve keeps: Claude's merged text, or the side it chose as that side reads.
function approvedText(item: BaseConflictItem): string {
  const proposal = item.proposal;
  if (proposal === null) {
    throw new ConflictDecisionRefusedError(
      'Claude has not proposed a fix for this conflict yet: use a side, or edit one.',
    );
  }
  switch (proposal.choice) {
    case 'merged': {
      return proposal.text ?? '';
    }
    case 'left': {
      return item.left ?? '';
    }
    case 'right': {
      return item.right ?? '';
    }
  }
}

// The decision as it is stored: its outcome and the text it keeps (null for a side).
function decisionOf(
  item: BaseConflictItem,
  outcome: ConflictDecisionOutcome,
  text: string | null,
): { outcome: ConflictDecisionOutcome; text: string | null } {
  if (item.kind === 'file' && outcome !== 'left' && outcome !== 'right') {
    throw new ConflictDecisionRefusedError(
      `${item.path} is a whole-file conflict: use the left side or the right side.`,
    );
  }
  if (outcome === 'left' || outcome === 'right') return { outcome, text: null };
  if (outcome === 'approved') return { outcome, text: approvedText(item) };
  if (text === null) {
    throw new ConflictDecisionRefusedError('An edit needs its text: write the lines to keep.');
  }
  if (hasMarkerLine(text)) {
    throw new ConflictDecisionRefusedError(
      'The text still holds a conflict-marker line (<<<<<<<, |||||||, ======= or >>>>>>>): keep the resolved lines only.',
    );
  }
  return { outcome, text };
}

/** A person's decision on one conflict; a later one replaces it. The conflict as it now stands. */
export async function decideConflict(input: DecideConflictInput): Promise<BaseConflictItem | null> {
  const cr = await crOf(input.changeRequestId);
  if (cr === null) return null;
  controllable(cr);
  const merge = await openNamed(cr.id, input.baseConflictId);
  const item = merge.items.find((i) => i.id === input.itemId);
  if (item === undefined) throw new ConflictNotFoundError(input.itemId);
  const decided = await getBaseConflicts().decide(
    item.id,
    decisionOf(item, input.outcome, input.text),
    input.by,
  );
  if (decided === null) {
    throw new BaseConflictChangedError(
      'The merge conflict was merged or replaced while you decided. Read it again.',
    );
  }
  await getCrChangeNotifier().bump(cr.id, 'base_conflict.decided');
  return decided;
}

/** Claude asked again, after its proposal failed. False when there is no such CR. */
export async function proposeAgain(
  changeRequestId: string,
  baseConflictId: string,
): Promise<boolean> {
  const cr = await crOf(changeRequestId);
  if (cr === null) return false;
  controllable(cr);
  const merge = await openNamed(cr.id, baseConflictId);
  if (!(await getBaseConflicts().requeueProposal(merge.id, null))) {
    const now = await getBaseConflicts().get(merge.id);
    throw new ProposalNotFailedError(now?.proposalState ?? merge.proposalState);
  }
  await getCrChangeNotifier().bump(cr.id, 'base_conflict.requeued');
  return true;
}
