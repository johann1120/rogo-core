import { type ApprovalDecisionResult, parseViaActorId } from '@rogo/api-schemas';
import {
  ApprovalNotFoundError,
  ApprovalUnknownToolError,
  getApprovalService,
} from '../../../platform/core/agent-approvals/ApprovalService.js';
import { actToolNamed } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import { getConversationAccess } from '../ports/ConversationAccess.port.js';
import { ConversationRefusedError, type ConversationView } from '../ports/Conversations.port.js';
import { accessStatus } from './access.js';

export async function decideConversationCard(
  conv: ConversationView,
  by: string,
  requestId: string,
  decision: 'approve' | 'reject',
  viewer: Viewer,
): Promise<ApprovalDecisionResult> {
  const service = getApprovalService();
  const request = await service.get(requestId);
  const via = request === null ? null : parseViaActorId(request.requestedBy);
  const named = request === null ? undefined : actToolNamed(request.tool);
  if (
    request === null ||
    via?.way !== 'conversation' ||
    via.conversationId !== conv.id ||
    named === undefined
  ) {
    throw new ConversationRefusedError('NOT_FOUND', 'No such card in this conversation.', 404);
  }
  const allowed = await getConversationAccess().canCallTool(
    person(by),
    conv,
    { toolset: named.toolset, tool: named.tool.name },
    request.args,
  );
  if (!allowed.ok) {
    throw new ConversationRefusedError(allowed.code, allowed.says, accessStatus(allowed));
  }
  try {
    const decided =
      decision === 'approve'
        ? await service.approve(requestId, by, viewer)
        : await service.reject(requestId, by);
    return { request: service.view(decided.request), changed: decided.changed };
  } catch (error) {
    if (error instanceof ApprovalNotFoundError) {
      throw new ConversationRefusedError('NOT_FOUND', error.message, 404);
    }
    if (error instanceof ApprovalUnknownToolError) {
      throw new ConversationRefusedError('UNKNOWN_TOOL', error.message, 409);
    }
    throw error;
  }
}
