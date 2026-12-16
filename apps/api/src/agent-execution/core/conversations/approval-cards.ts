// An act's card and its outcome on the conversation's side (_plans/mvp-rework/11-rogo-toolsets.md,
// A2–A3): the one emit point of `approval.decided`, and the outcome lines the next turn carries.
// What each part is for is the port's header (`ConversationApprovalCards.port.ts`).
//
// `settled` is registered on the approval service (`onSettled`) from the composition root; the
// service tells it once per request this process moves to a final status. A request filed by a
// System, or by a person's editor, is none of a conversation's and is skipped. The event goes into
// the conversation's transcript and room through `SessionHost.emit`, whether its session is live
// or parked (the card rebuilds from the transcript and `GET /api/agent-approvals/:id`).

import { parseViaActorId, reversibleActResultSchema } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import type { ApprovalRequest } from '../../../platform/core/agent-approvals/ApprovalRequests.port.js';
import type { ApprovalService } from '../../../platform/core/agent-approvals/ApprovalService.js';
import { actToolNamed } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import type { ConversationApprovalCards } from '../ports/ConversationApprovalCards.port.js';
import type { Conversations } from '../ports/Conversations.port.js';
import type { SessionHost } from '../ports/SessionHost.port.js';

const FINAL = ['approved', 'failed', 'rejected', 'withdrawn', 'expired'] as const;
type FinalStatus = (typeof FINAL)[number];

const isFinal = (status: string): status is FinalStatus =>
  (FINAL as readonly string[]).includes(status);

// How many decided requests one turn's text names at most.
const LINES_MAX = 20;
// How many told ids are kept (a conversation's own act tool answered them in its turn).
const TOLD_MAX = 1000;

// The outcome of a request, in a sentence a model reads: what happened and whether anything was
// done.
export function outcomeWords(request: Pick<ApprovalRequest, 'status' | 'result'>): string {
  const message = request.result?.message;
  switch (request.status) {
    case 'approved': {
      return 'approved and done';
    }
    case 'failed': {
      if (request.result?.code === 'stale') {
        return 'approved, but not done: what it was about changed since you asked';
      }
      return message === undefined
        ? 'approved, but it did not go through'
        : `approved, but it did not go through (${message})`;
    }
    case 'rejected': {
      return 'rejected; nothing was done';
    }
    case 'withdrawn': {
      return 'withdrawn; nothing was done';
    }
    case 'expired': {
      return 'left undecided until it expired; nothing was done';
    }
    case 'claimed': {
      return 'approved; it is running';
    }
    case 'pending': {
      return 'still waiting for the person';
    }
  }
}

function reversibleOf(output: unknown) {
  const direct = reversibleActResultSchema.safeParse(output);
  if (direct.success || output === null || typeof output !== 'object') return direct;
  return reversibleActResultSchema.safeParse(new Map(Object.entries(output)).get('output'));
}

export interface ConversationApprovalCardsDeps {
  host: () => SessionHost;
  conversations: () => Conversations;
  approvals: () => Pick<ApprovalService, 'list' | 'view'>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

export class ConversationApprovalCardsService implements ConversationApprovalCards {
  private readonly toldIds = new Set<string>();

  constructor(private readonly deps: ConversationApprovalCardsDeps) {}

  async settled(request: ApprovalRequest): Promise<void> {
    if (!isFinal(request.status)) return;
    const via = parseViaActorId(request.requestedBy);
    if (via?.way !== 'conversation') return;
    const conversation = await this.deps.conversations().find(via.conversationId);
    if (conversation === null) {
      this.deps.logger.warn(
        { requestId: request.id, conversationId: via.conversationId },
        'conversation.approval.no_conversation',
      );
      return;
    }
    const says = request.result?.message;
    await this.deps.host().emit(conversation.sessionKey, {
      kind: 'approval.decided',
      actor: 'system',
      refId: request.id,
      status: request.status,
      decidedBy: request.decidedBy,
      ...(request.result !== null && { resultCode: request.result.code }),
      ...(says !== undefined && { says: says.slice(0, 4000) }),
    });
    const metadata = reversibleOf(request.result?.output);
    const named = actToolNamed(request.tool);
    if (request.status === 'approved' && metadata.success && named?.tool.act?.reversible === true) {
      await this.deps.host().emit(conversation.sessionKey, {
        kind: 'act.completed',
        actor: 'system',
        refId: `approved:${request.id}`,
        toolset: named.toolset,
        tool: named.tool.name,
        summary: this.deps.approvals().view(request).toolSays.slice(0, 4000),
        undo: metadata.data.undo,
        ...(metadata.data.preview === undefined ? {} : { preview: metadata.data.preview }),
      });
    }
    this.deps.logger.info(
      { requestId: request.id, conversationId: conversation.id, status: request.status },
      'conversation.approval.decided',
    );
  }

  told(requestId: string): void {
    this.toldIds.add(requestId);
    // Bounded: the oldest go first (a told id matters only until the conversation's next turn).
    if (this.toldIds.size > TOLD_MAX) {
      const [oldest] = this.toldIds;
      if (oldest !== undefined) this.toldIds.delete(oldest);
    }
  }

  async outcomeLines(conversationId: string, since: Date | null): Promise<string[]> {
    const decided = await this.deps.approvals().list({
      status: FINAL,
      requestedByPrefix: `via:${conversationId}:`,
      ...(since !== null && { decidedSince: since }),
      limit: LINES_MAX,
    });
    return decided
      .filter((request) => !this.toldIds.has(request.id))
      .toSorted((a, b) => (a.decidedAt?.getTime() ?? 0) - (b.decidedAt?.getTime() ?? 0))
      .map((request) => {
        const says = this.deps.approvals().view(request).toolSays;
        return `- Your request ${request.id} (${says}) was ${outcomeWords(request)}.`;
      });
  }
}

// The lines put before a turn's text: what the person decided on this conversation's cards since
// the previous turn began. Empty: the text as it was.
export function withOutcomes(lines: readonly string[], text: string): string {
  if (lines.length === 0) return text;
  return [
    'Since your last turn, the person decided on requests you made (each a card in this conversation):',
    ...lines,
    '',
    text,
  ].join('\n');
}
