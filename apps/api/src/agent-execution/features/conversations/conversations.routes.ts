import { conversationActSourceSchema, conversationCaptureBodySchema } from '@rogo/api-schemas';
import {
  captureConversationMessage,
  conversationCaptureDestinations,
  undoConversationAct,
} from '../../core/conversations/acts.js';
// The base conversation's one route set (_plans/mvp-rework/02-base-conversation.md, A4), mounted at
// `/api/conversations`, for every purpose:
//
// - `GET /:id`: the conversation as the base sees it (`ConversationView`)
// - `POST /:id/messages`: `{ text, localId?, attachmentIds?, priority?, context? }` → 202 `{ outcome }`
// - `POST /:id/answers`: `{ batchRefId, answers[], skipReason? }` (empty `answers` = skip) → 202
// - `GET /:id/events`: its transcript, `since` / `limit`, as a session's is served
// - `POST /:id/close`: a row purpose's conversation closed → 200
// - `GET /:id/access`: what the asking person may do here (12, A4) → `{ read, write, stepIn, tools,
//   you }`; `tools` says, for each act the purpose offers, whether this person may click its card
//   (12 B5)
// - `POST /:id/approvals/:requestId/approve` and `…/reject` (11 A3, 12 B5): a click on an act's
//   card. The request must be this conversation's (`requestedBy` `via:<id>:…`), and the clicker
//   must be able to make the call themselves — `canCallTool` with their own grants, read now (the
//   click is the approval; no second person). Then the approval service decides it: an approve
//   runs the stored call once (`approvedBy` the clicker), as the approval page's does. The route
//   does not emit: the service's terminal-status observer says `approval.decided`.
//
// `:id` is the conversation's id: a row of any purpose, else a ticket (`cr_step`). Persons only, as
// target chat's routes are (a System is refused); `ConversationAccess` decides the rest, by the
// purpose's rules (12, A2). Every refusal is a `ConversationRefusedError`, answered here, once, with
// its own code and status.
// Opening stays each purpose's own (target chat `POST /api/target-chats`, a ticket's start, an
// intake's start): each needs its own inputs.

import {
  type ApprovalDecisionResult,
  type ConversationAccessWire,
  type ConversationAnswerBody,
  type ConversationMessageBody,
  conversationAnswerBodySchema,
  conversationMessageBodySchema,
  sessionEventsQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import {
  getToolset,
  TOOLSET_IDS,
  type ToolsetId,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { accessStatus } from '../../core/conversations/access.js';
import { decideConversationCard } from '../../core/conversations/card-decision.js';
import { getAgentSessionLog } from '../../core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../core/ports/ConversationAccess.port.js';
import { purposeById, type ToolRef } from '../../core/ports/ConversationPurposes.port.js';
import {
  ConversationRefusedError,
  type ConversationView,
  getConversations,
} from '../../core/ports/Conversations.port.js';

export const conversationsRouter: ExpressRouter = Router();

// A row's id, a ticket's id: whatever the purpose keys its conversations by.
const idParamsSchema = z.object({ id: z.string().min(1).max(200) });

function personOf(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor.sub;
}

// The one place a refusal becomes an HTTP answer.
async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConversationRefusedError) {
      throw new HttpError(error.status, error.code, error.message, error.details, {
        retriable: error.status === 503,
        cause: error,
      });
    }
    throw error;
  }
}

// The conversation, if the person may read it (`ConversationAccess`, 12 A2).
async function readable(id: string, by: string): Promise<ConversationView> {
  const conv = await getConversations().find(id);
  if (conv === null) throw new HttpError(404, 'NOT_FOUND', `No conversation ${id}`);
  const decision = await getConversationAccess().canRead(person(by), conv);
  if (!decision.ok) {
    throw new HttpError(accessStatus(decision), decision.code, decision.says, undefined, {
      retriable: decision.code === 'UNAVAILABLE',
    });
  }
  return conv;
}

conversationsRouter.get('/:id', validate({ params: idParamsSchema }), async (req, res) => {
  const by = personOf(req);
  const { id } = req.params as { id: string };
  res.json({ data: await readable(id, by) });
});

// What the asking person may do here (12, A4): read, write, step into its run; each act card's
// tool (12 B5). A conversation they may not read is answered as the read is (403 / 404).
conversationsRouter.get('/:id/access', validate({ params: idParamsSchema }), async (req, res) => {
  const by = personOf(req);
  const { id } = req.params as { id: string };
  const conv = await readable(id, by);
  const access = getConversationAccess();
  const asker = person(by);
  const acts = actsOf(conv);
  const [write, stepIn, offered] = await Promise.all([
    access.canWrite(asker, conv),
    access.canStepIn(asker, conv.sessionKey),
    acts.length === 0 ? Promise.resolve([]) : access.offeredTools(asker, conv, acts),
  ]);
  const may = new Set(offered.map((ref) => `${ref.toolset}.${ref.tool}`));
  const body: ConversationAccessWire = {
    read: true,
    write: write.ok,
    stepIn: stepIn.ok,
    tools: Object.fromEntries(
      acts.map((ref) => [`${ref.toolset}.${ref.tool}`, may.has(`${ref.toolset}.${ref.tool}`)]),
    ),
    you: by,
  };
  res.json({ data: body });
});

const isToolsetId = (value: string): value is ToolsetId =>
  (TOOLSET_IDS as readonly string[]).includes(value);

// The acts the conversation's purpose offers (its allow-list's act rows in the catalog): what an
// act card can be about here.
function actsOf(conv: ConversationView): ToolRef[] {
  const allowList = purposeById(conv.purpose)?.toolsets?.(conv) ?? [];
  return allowList.filter((ref) => {
    if (!isToolsetId(ref.toolset)) return false;
    try {
      return getToolset(ref.toolset).tools.some((t) => t.name === ref.tool && t.effect === 'act');
    } catch (error) {
      // A toolset this process does not register: no act card for it.
      getLogger().debug({ toolset: ref.toolset, err: error }, 'conversation.toolset.unregistered');
      return false;
    }
  });
}

// A click on an act's card (11 A3, 12 B5): this conversation's request, the clicker's own check,
// then the decision (`decideConversationCard`).
async function decideCard(
  req: Request,
  decision: 'approve' | 'reject',
  viewer: Viewer,
): Promise<ApprovalDecisionResult> {
  const by = personOf(req);
  const { id, requestId } = req.params as { id: string; requestId: string };
  const conv = await readable(id, by);
  try {
    return await decideConversationCard(conv, by, requestId, decision, viewer);
  } catch (error) {
    if (error instanceof ConversationRefusedError) {
      throw new HttpError(error.status, error.code, error.message, undefined, {
        retriable: error.code === 'UNKNOWN_TOOL' || error.code === 'UNAVAILABLE',
        ...(error.cause !== undefined && { cause: error.cause }),
      });
    }
    throw error;
  }
}

const cardParamsSchema = z.object({
  id: z.string().min(1).max(200),
  requestId: z.uuid(),
});

conversationsRouter.post(
  '/:id/approvals/:requestId/approve',
  validate({ params: cardParamsSchema }),
  async (req, res) => {
    res.json({ data: await decideCard(req, 'approve', viewerOf(res)) });
  },
);

conversationsRouter.post(
  '/:id/approvals/:requestId/reject',
  validate({ params: cardParamsSchema }),
  async (req, res) => {
    res.json({ data: await decideCard(req, 'reject', viewerOf(res)) });
  },
);

conversationsRouter.post(
  '/:id/messages',
  validate({ params: idParamsSchema, body: conversationMessageBodySchema }),
  async (req, res) => {
    const by = personOf(req);
    const { id } = req.params as { id: string };
    const body = req.body as ConversationMessageBody;
    const conv = await readable(id, by);
    const outcome = await orHttp(() =>
      getConversations().deliver(conv.sessionKey, {
        text: body.text,
        by,
        ...(body.localId !== undefined && { localId: body.localId }),
        ...(body.attachmentIds !== undefined && { attachmentIds: body.attachmentIds }),
        ...(body.priority !== undefined && { priority: body.priority }),
        ...(body.context !== undefined && { context: body.context }),
      }),
    );
    res.status(202).json({ data: { outcome } });
  },
);

conversationsRouter.post(
  '/:id/answers',
  validate({ params: idParamsSchema, body: conversationAnswerBodySchema }),
  async (req, res) => {
    const by = personOf(req);
    const { id } = req.params as { id: string };
    const body = req.body as ConversationAnswerBody;
    const conv = await readable(id, by);
    const answers = body.answers.map((a) => ({
      questionId: a.questionId,
      ...(a.optionId !== undefined && { optionId: a.optionId }),
      ...(a.text !== undefined && { text: a.text }),
    }));
    const outcome = await orHttp(() =>
      getConversations().answer(conv.sessionKey, body.batchRefId, answers, by, body.skipReason),
    );
    res.status(202).json({ data: { outcome } });
  },
);

// The transcript: the latest window, or everything after a cursor.
conversationsRouter.get('/:id/events', validate({ params: idParamsSchema }), async (req, res) => {
  const by = personOf(req);
  const { id } = req.params as { id: string };
  const conv = await readable(id, by);
  const parsed = sessionEventsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    throw new HttpError(400, 'INVALID_QUERY', '`since` and `limit` must be integers');
  }
  const { since, limit } = parsed.data;
  const log = getAgentSessionLog();
  const events =
    since === undefined
      ? await log.readLatest(conv.sessionKey, limit ?? 200)
      : await log.readSince(conv.sessionKey, since, limit);
  res.json({
    data: {
      ticketId: conv.sessionKey,
      events,
      cursor: events.at(-1)?.seq ?? since ?? 0,
      hasMore: limit !== undefined && events.length === limit,
    },
  });
});

conversationsRouter.post('/:id/close', validate({ params: idParamsSchema }), async (req, res) => {
  const by = personOf(req);
  const { id } = req.params as { id: string };
  await orHttp(() => getConversations().close(id, by));
  res.json({ data: { closed: true } });
});

conversationsRouter.post(
  '/:id/acts/undo',
  validate({ params: idParamsSchema, body: conversationActSourceSchema }),
  async (req, res) => {
    const by = personOf(req);
    const { id } = idParamsSchema.parse(req.params);
    const conv = await readable(id, by);
    const source = conversationActSourceSchema.parse(req.body);
    res.json({ data: await orHttp(() => undoConversationAct(conv, by, source, viewerOf(res))) });
  },
);
conversationsRouter.get(
  '/:id/capture-destinations',
  validate({ params: idParamsSchema }),
  async (req, res) => {
    const by = personOf(req);
    const { id } = idParamsSchema.parse(req.params);
    const conv = await readable(id, by);
    res.json({
      data: await orHttp(() => conversationCaptureDestinations(conv, by, viewerOf(res))),
    });
  },
);
conversationsRouter.post(
  '/:id/capture',
  validate({ params: idParamsSchema, body: conversationCaptureBodySchema }),
  async (req, res) => {
    const by = personOf(req);
    const { id } = idParamsSchema.parse(req.params);
    const conv = await readable(id, by);
    const source = conversationCaptureBodySchema.parse(req.body);
    res.json({
      data: await orHttp(() => captureConversationMessage(conv, by, source, viewerOf(res))),
    });
  },
);
