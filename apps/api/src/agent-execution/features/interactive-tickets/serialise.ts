import type { InteractiveTicket } from '@rogo/api-schemas';

import { getDeliverableSpec } from '../../../change-requests/core/deliverables/index.js';
import type { TicketDeepLinks } from '../../../change-requests/core/human-loop/ticket-deep-link.js';
import type { InteractiveTicketRow } from '../../core/domain/interactive-ticket.js';

const NO_LINKS: TicketDeepLinks = { web: null, vscodeRemote: null };

export function serialiseTicket(
  t: InteractiveTicketRow,
  links: TicketDeepLinks = NO_LINKS,
): InteractiveTicket {
  return {
    id: t.id,
    changeRequestId: t.changeRequestId,
    phaseId: t.phaseId,
    activityType: t.activityType,
    deliverableKind: getDeliverableSpec(t.activityType).kind,
    activityRecordId: t.activityRecordId,
    kind: t.kind,
    status: t.status,
    outcome: t.outcome,
    comments: t.comments,
    crNumber: t.crNumber,
    crSlug: t.crSlug,
    repositoryId: t.repositoryId,
    worktreePath: t.worktreePath,
    branch: t.branch,
    stepKey: t.stepKey,
    promptSeed: t.promptSeed,
    priorComments: t.priorComments,
    assigneeUserId: t.assigneeUserId,
    correlationId: t.correlationId,
    createdAt: t.createdAt.toISOString(),
    resolvedAt: t.resolvedAt?.toISOString() ?? null,
    resolvedByUserId: t.resolvedByUserId,
    deepLink: links.web,
    vscodeDeepLink: links.vscodeRemote,
  };
}
