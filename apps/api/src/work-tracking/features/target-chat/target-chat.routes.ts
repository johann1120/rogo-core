// Target chat (_plans/target-chat-and-attachments.md, 3.5), mounted at `/api/target-chats`:
//
// - `POST /`: a conversation about one target (`{ type, ref, state, descriptor?, activity? }`),
//   no session yet; 422 NO_AGENT when no hosted assistant is assigned
// - `GET /:id`: the conversation and its proposals, each with its decisions
// - `POST /:id/messages`: the person's words, the target's state, files — a thin caller of the base
//   conversation's `deliver` (_plans/mvp-rework/02-base-conversation.md, A4): echoed, then sent, or
//   the session opened in the background; answers 202 before that open ends
// - `GET /:id/session/events`: its transcript, as a session's is served
// - `POST /:id/proposals/:proposalId/decisions`: a person's decision on one proposed field
// - `DELETE /:id`: closes it — the session, the folder, the files' links
//
// Only its opener talks in, decides in or closes a conversation; any person may read one. None
// declares `allowsSystems()`: a System is refused by the default deny.

import {
  idParamSchema,
  sessionEventsQuerySchema,
  type TargetChatDecisionBody,
  type TargetChatMessageBody,
  type TargetChatOpenBody,
  type TargetChatWire,
  type TargetProposalWire,
  targetChatDecisionBodySchema,
  targetChatMessageBodySchema,
  targetChatOpenBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';

import { SessionAlreadyOpenError } from '../../../agent-execution/core/domain/session-errors.js';
import { getAgentSessionLog } from '../../../agent-execution/core/ports/AgentSessionLog.port.js';
import { ConversationRefusedError } from '../../../agent-execution/core/ports/Conversations.port.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { AttachmentRefusedError } from '../../core/ports/Attachments.port.js';
import {
  TARGET_CHAT_REFUSAL_STATUS,
  TargetChatRefusedError,
} from '../../core/target-chat/errors.js';
import type { StoredProposal } from '../../core/target-chat/ports/TargetChatStore.port.js';
import {
  getTargetChatService,
  type TargetChatView,
} from '../../core/target-chat/TargetChatService.js';

export const targetChatRouter: ExpressRouter = Router();

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // A message's file that is not the conversation's customer's, or one too many.
    if (error instanceof AttachmentRefusedError) {
      throw new HttpError(422, `ATTACHMENT_${error.refusal}`, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    if (error instanceof TargetChatRefusedError) {
      throw new HttpError(
        TARGET_CHAT_REFUSAL_STATUS[error.refusal],
        error.refusal,
        error.message,
        undefined,
        { retriable: false, cause: error },
      );
    }
    // The base conversation's refusals, and target chat's own as the base passed them on.
    if (error instanceof ConversationRefusedError) {
      throw new HttpError(error.status, error.code, error.message, undefined, {
        retriable: error.status === 503,
        cause: error,
      });
    }
    // Another process drives the conversation's session (a lease held elsewhere): try again later.
    if (error instanceof SessionAlreadyOpenError) {
      throw new HttpError(409, 'SESSION_BUSY', error.message, undefined, {
        retriable: true,
        cause: error,
      });
    }
    throw error;
  }
}

// The default deny keeps Systems out; a request with no person is refused the same way.
function personOf(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor.sub;
}

function wireProposal(proposal: StoredProposal): TargetProposalWire {
  const fields = Object.keys(proposal.changes);
  return {
    id: proposal.id,
    conversationId: proposal.conversationId,
    changes: proposal.changes,
    rationale: proposal.rationale,
    descriptorVersion: proposal.descriptorVersion,
    seen: proposal.seen,
    decisions: proposal.decisions.map((d) => ({
      field: d.field,
      outcome: d.outcome,
      ...(d.value !== null && { value: d.value }),
      decidedBy: d.decidedBy,
      decidedAt: d.decidedAt.toISOString(),
    })),
    status: fields.every((f) => proposal.decisions.some((d) => d.field === f))
      ? 'decided'
      : 'pending',
    createdAt: proposal.createdAt.toISOString(),
  };
}

function wireChat({ conversation, proposals }: TargetChatView): TargetChatWire {
  return {
    id: conversation.id,
    type: conversation.type,
    customerId: conversation.customerId,
    activityType: conversation.activityType,
    agentId: conversation.agentId,
    state: conversation.state,
    sessionKey: conversation.sessionKey,
    openedBy: conversation.openedBy,
    createdAt: conversation.createdAt.toISOString(),
    lastActivityAt: conversation.lastActivityAt.toISOString(),
    proposals: proposals.map((p) => wireProposal(p)),
  };
}

const proposalParamSchema = z.object({ id: z.uuid(), proposalId: z.uuid() });

async function viewOf(id: string, sub: string): Promise<TargetChatView> {
  const view = await orHttp(() => getTargetChatService().readAs(sub, id));
  if (view === null) throw new HttpError(404, 'NOT_FOUND', `No conversation ${id}`);
  return view;
}

targetChatRouter.post('/', validate({ body: targetChatOpenBodySchema }), async (req, res) => {
  const person = personOf(req);
  const body = req.body as TargetChatOpenBody;
  const view = await orHttp(() =>
    getTargetChatService().open(person, {
      type: body.type,
      ref: body.ref,
      state: body.state,
      ...(body.descriptor !== undefined && { descriptor: body.descriptor }),
      ...(body.activity !== undefined && { activity: body.activity }),
    }),
  );
  res.status(201).json({ data: wireChat(view) });
});

targetChatRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const person = personOf(req);
  const { id } = req.params as { id: string };
  res.json({ data: wireChat(await viewOf(id, person)) });
});

targetChatRouter.post(
  '/:id/messages',
  validate({ params: idParamSchema, body: targetChatMessageBodySchema }),
  async (req, res) => {
    const person = personOf(req);
    const { id } = req.params as { id: string };
    const body = req.body as TargetChatMessageBody;
    await orHttp(() =>
      getTargetChatService().tell(person, id, {
        text: body.text,
        state: body.state,
        ...(body.descriptor !== undefined && { descriptor: body.descriptor }),
        ...(body.attachmentIds !== undefined && { attachmentIds: body.attachmentIds }),
        ...(body.localId !== undefined && { localId: body.localId }),
      }),
    );
    res.status(202).json({ data: wireChat(await viewOf(id, person)) });
  },
);

// The transcript: the latest window, or everything after a cursor.
targetChatRouter.get(
  '/:id/session/events',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const person = personOf(req);
    const { id } = req.params as { id: string };
    const { conversation } = await viewOf(id, person);
    const parsed = sessionEventsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new HttpError(400, 'INVALID_QUERY', '`since` and `limit` must be integers');
    }
    const { since, limit } = parsed.data;
    const log = getAgentSessionLog();
    const events =
      since === undefined
        ? await log.readLatest(conversation.sessionKey, limit ?? 200)
        : await log.readSince(conversation.sessionKey, since, limit);
    res.json({
      data: {
        ticketId: conversation.sessionKey,
        events,
        cursor: events.at(-1)?.seq ?? since ?? 0,
        hasMore: limit !== undefined && events.length === limit,
      },
    });
  },
);

targetChatRouter.post(
  '/:id/proposals/:proposalId/decisions',
  validate({ params: proposalParamSchema, body: targetChatDecisionBodySchema }),
  async (req, res) => {
    const person = personOf(req);
    const { id, proposalId } = req.params as { id: string; proposalId: string };
    const body = req.body as TargetChatDecisionBody;
    const proposal = await orHttp(() =>
      getTargetChatService().decide(person, id, proposalId, {
        field: body.field,
        outcome: body.outcome,
        ...(body.value !== undefined && { value: body.value }),
      }),
    );
    res.json({ data: wireProposal(proposal) });
  },
);

targetChatRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const person = personOf(req);
  const { id } = req.params as { id: string };
  const closed = await orHttp(() => getTargetChatService().closeAs(person, id));
  res.json({ data: { closed } });
});
