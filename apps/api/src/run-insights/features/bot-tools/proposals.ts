// `work_item_propose` and `work_item_proposals` (_plans/cr-retro/bots-work-items-messaging-routines.md,
// 1.4): the one way any bot starts a work item, on both toolsets — a customer's System on `/api/mcp`,
// an operations System on `/api/mcp/ops`. Each a thin call to the published port; a proposal is
// inert until a person accepts it in Rogo. A bot is answered the proposal's key, status, link and
// its work item's number, never the work item's title or text (arch.bot-integration).

import type {
  WorkItemProposalRef,
  workItemProposalsInputSchema,
  workItemProposeInputSchema,
} from '@rogo/api-schemas';
import type { z } from 'zod';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { orProposalHttp } from '../../../shared/features/_shared/proposal-errors.js';
import {
  getWorkItemProposals,
  type LinkedProposal,
} from '../../../work-tracking/core/ports/WorkItemProposals.port.js';

function refOf({ proposal, link }: LinkedProposal): WorkItemProposalRef {
  return {
    id: proposal.id,
    key: proposal.key,
    kind: proposal.kind,
    status: proposal.status,
    link,
    workItemRef: proposal.workItemRef,
    createdAt: proposal.createdAt.toISOString(),
    decidedAt: proposal.decidedAt?.toISOString() ?? null,
  };
}

export async function workItemPropose(
  caller: ToolCaller,
  args: z.infer<typeof workItemProposeInputSchema>,
  viewer: Viewer,
): Promise<WorkItemProposalRef> {
  const { kind, rationale, key, proposedBy, changeRequestId, ...draft } = args;
  const proposed = await orProposalHttp(() =>
    getWorkItemProposals().propose(
      caller,
      {
        kind,
        rationale,
        key,
        draft,
        ...(proposedBy !== undefined && { proposedBy }),
        ...(changeRequestId !== undefined && { changeRequestId }),
      },
      viewer,
    ),
  );
  return refOf(proposed);
}

export async function workItemProposals(
  caller: ToolCaller,
  { status, limit }: z.infer<typeof workItemProposalsInputSchema>,
): Promise<{ proposals: WorkItemProposalRef[] }> {
  const rows = await getWorkItemProposals().listFor(caller, {
    limit,
    ...(status !== undefined && { status }),
  });
  return { proposals: rows.map((row) => refOf(row)) };
}

export const PROPOSE_DESCRIPTION =
  'Propose one work item (a Request, a Bug or Tech debt) for a person to accept in Rogo. Its fields are `work_item_create`\'s: every kind `title`, `description`, `acceptanceCriteria`; a Request `requestType`, `why`; a Bug `expected` (required), `severity`, `steps`, `environment`, `evidence`, `proposedFix`; Tech debt `cost` (required), `proposedFix`, `foundIn`, `category`. A field its kind does not take is kept in the description under "Other fields". `attachmentIds` names files already uploaded with file_upload; the proposal keeps them until it is decided. Nothing is filed until a person accepts it; give the operator the link, and never say it is filed. `key` is your stable name for the change, prefixed with your name (`models/…`): proposing it again answers the same proposal, and a declined key is refused until a person reconsiders it.';

export const PROPOSALS_DESCRIPTION =
  'Your own proposals, newest first: key, status (pending, accepted, declined), link, and the work item number once filed.';
