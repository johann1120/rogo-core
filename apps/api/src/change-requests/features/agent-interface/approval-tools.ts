// The change request agent interface's approval tools (_plans/change-request-agent-interface.md,
// 2.6), each a thin call to the approval service (`platform/core/agent-approvals`):
//
// - `pending_approvals`: the caller's requests — pending by default — newest first.
// - `withdraw_request`: the caller takes back one of their pending requests, when the facts it
//   was made on changed. Another's request is refused; one no longer pending is returned as it
//   stands, `changed: false`. From a conversation it is a card about the request's own subject
//   (`WITHDRAW_CARD`).
//
// Systems retain exact actor-id ownership. A person's stored subject unifies their editor and
// conversation origins; every row also requires current viewing access to its stored subject.
// Expiry is the service's sweep's; forbidden withdrawals never reach its mutation path.

import {
  type ApprovalRequestWire,
  type PendingApprovalsResult,
  type pendingApprovalsInputSchema,
  type WithdrawRequestResult,
  withdrawRequestInputSchema,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';

import { decisionFor } from '../../../organization/core/ports/Grants.port.js';
import type {
  ApprovalReference,
  ApprovalRequestFilter,
} from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import {
  ApprovalForbiddenError,
  ApprovalNotFoundError,
  getApprovalService,
} from '../../../platform/core/agent-approvals/ApprovalService.js';
import { getSubjectCustomers } from '../../../platform/core/ports/SubjectCustomers.port.js';
import { personCardAct } from '../../../platform/features/agent-interface/person-card-act.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import {
  actorId,
  type PersonViaModelActor,
  type ToolCaller,
} from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

// The encoded requester, preserving how the authenticated caller reached the tool.
export function requesterOf(caller: ToolCaller): string {
  return actorId(caller);
}

const PERSONAL_PAGE_SIZE = 50;

// Ownership is necessary but does not retain access to a customer's data after a grant is revoked.
// Resolve the stored subject before rendering any of its call text or allowing a withdrawal.
async function visibleToPerson(
  caller: PersonViaModelActor,
  request: ApprovalReference,
  view: Viewer,
): Promise<boolean> {
  const place = await getSubjectCustomers().placeOf(
    request.subject.kind === 'change_request' ? 'changeRequestId' : 'workItemId',
    request.subject.id,
  );
  return (
    (caller.customerId == null || caller.customerId === place?.customerId) &&
    (await decisionFor(view, 'cr.view', place)) === 200
  );
}

function sayRequests(
  requests: readonly ApprovalRequestWire[],
  statuses: readonly string[],
): string {
  if (requests.length === 0) return `You have no ${statuses.join(' or ')} approval requests.`;
  const lines = requests.map(
    (r) => `${r.toolSays} (${r.status}, request ${r.id}, expires ${r.expiresAt})`,
  );
  return `${countOf(requests.length, 'request', 'requests')} ${statuses.join(' or ')}: ${lines.join('; ')}.`;
}

async function personalRequest(
  caller: PersonViaModelActor,
  ref: ApprovalReference,
  grants: Viewer,
  input: z.infer<typeof pendingApprovalsInputSchema>,
): Promise<ApprovalRequestWire | null> {
  if (!(await visibleToPerson(caller, ref, grants))) return null;
  const service = getApprovalService();
  const row = await service.get(ref.id);
  if (row?.requestedBySub !== caller.sub || !input.status.includes(row.status)) return null;
  return service.view(row);
}

async function personalApprovals(
  caller: PersonViaModelActor,
  input: z.infer<typeof pendingApprovalsInputSchema>,
  grants: Viewer,
): Promise<ApprovalRequestWire[]> {
  const service = getApprovalService();
  const requests: ApprovalRequestWire[] = [];
  let before: ApprovalRequestFilter['before'];
  for (;;) {
    const page = await service.references({
      requestedBySub: caller.sub,
      status: input.status,
      limit: PERSONAL_PAGE_SIZE,
      ...(input.subject !== undefined && { subject: input.subject }),
      ...(before !== undefined && { before }),
    });
    for (const request of page) {
      const row = await personalRequest(caller, request, grants, input);
      if (row !== null) requests.push(row);
      if (requests.length === input.limit) return requests;
    }
    const last = page.at(-1);
    if (last === undefined || page.length < PERSONAL_PAGE_SIZE) break;
    before = { createdAt: last.createdAt, id: last.id };
  }
  return requests;
}

export async function pendingApprovals(
  caller: ToolCaller,
  input: z.infer<typeof pendingApprovalsInputSchema>,
  viewer: Viewer,
): Promise<PendingApprovalsResult> {
  const service = getApprovalService();
  if (caller.kind !== 'system') {
    const requests = await personalApprovals(caller, input, viewer);
    return { says: sayRequests(requests, input.status), requests };
  }
  const listed = await service.list({
    requestedBy: requesterOf(caller),
    status: input.status,
    limit: input.limit,
    ...(input.subject !== undefined && { subject: input.subject }),
  });
  const requests = listed.map((request) => service.view(request));
  return { says: sayRequests(requests, input.status), requests };
}

function sayWithdrawn(request: ApprovalRequestWire, changed: boolean): string {
  if (changed) return `Withdrawn: ${request.toolSays}. Nothing was done.`;
  return `Request ${request.id} was no longer pending (it is ${request.status}); nothing was changed.`;
}

async function withdrawalSubject(caller: ToolCaller, requestId: string, viewer: Viewer) {
  const existing = await getApprovalService().get(requestId);
  if (
    existing &&
    (caller.kind === 'system' ||
      (existing.requestedBySub === caller.sub && (await visibleToPerson(caller, existing, viewer))))
  )
    return existing.subject;
  throw new HttpError(404, 'NOT_FOUND', 'No approval request you can withdraw.', undefined, {
    retriable: false,
  });
}

export async function withdrawRequest(
  caller: ToolCaller,
  input: z.infer<typeof withdrawRequestInputSchema>,
  viewer: Viewer,
): Promise<WithdrawRequestResult> {
  const service = getApprovalService();
  try {
    if (caller.kind !== 'system') await withdrawalSubject(caller, input.requestId, viewer);
    const { request, changed } = await service.withdraw(input.requestId, requesterOf(caller));
    const wire = service.view(request);
    return { says: sayWithdrawn(wire, changed), request: wire, changed };
  } catch (error) {
    if (error instanceof ApprovalNotFoundError) {
      throw new HttpError(404, 'NOT_FOUND', error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    if (error instanceof ApprovalForbiddenError) {
      throw new HttpError(403, 'NOT_REQUESTER', error.message, undefined, {
        retriable: false,
        remediation: 'withdraw only the requests pending_approvals lists',
        cause: error,
      });
    }
    throw error;
  }
}

// `withdraw_request` as a conversation's card: about the subject of the request it withdraws.
export const WITHDRAW_CARD = personCardAct({
  name: 'withdraw_request',
  input: withdrawRequestInputSchema,
  run: withdrawRequest,
  subjectOf: (caller, { requestId }, viewer) => withdrawalSubject(caller, requestId, viewer),
  describe: ({ requestId }) => `Withdraw approval request ${requestId}`,
});

// The approval tools, as `tools.ts` lists them beside the read tools.
export const APPROVAL_TOOLS = {
  pending_approvals: {
    description:
      'The approval requests you made, newest first — pending by default; `status` for others (`approved`, `failed`, `rejected`, `withdrawn`, `expired`, `claimed`), `subject` for one change request or work item. Each with the call in words, its status, its outcome once decided, and when it expires.',
    run: pendingApprovals,
  },
  withdraw_request: {
    description:
      'Withdraw one of your own pending approval requests, when the facts it was made on changed. Nothing it asked for is done. A request no longer pending is returned as it stands.',
    run: withdrawRequest,
    catalog: WITHDRAW_CARD.catalog,
  },
} as const;
