// The Run Analysis Service's routes (_plans/cr-retro/run-analysis-service.md, 7.3, 8.1), mounted at
// `/api/runs`. A question about a CR's run, and its answer, for a person or a System of the CR's
// customer: Systems cannot use sockets (rule.systems-default-deny), so they poll the answer. A
// conversation about runs, for a person: opened, told questions, closed, its transcript served as
// a session's is; the live stream is the room `agent-session:run-analysis:<id>`.

import {
  type AskRunQuestionBody,
  askRunQuestionBodySchema,
  type OpenRunConversationBody,
  openRunConversationBodySchema,
  type RunAnalysisWire,
  type RunConversationWire,
  runAnalysisParamSchema,
  runConversationParamSchema,
  runCrParamSchema,
  sessionEventsQuerySchema,
  type TellRunConversationBody,
  tellRunConversationBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { getAgentSessionLog } from '../../../agent-execution/core/ports/AgentSessionLog.port.js';
import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Actor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { ConversationRefusedError } from '../../core/run-analysis/conversations/RunConversations.js';
import type { Analysis } from '../../core/run-analysis/domain/analysis.js';
import type { Asker } from '../../core/run-analysis/domain/asker.js';
import type { Conversation } from '../../core/run-analysis/domain/conversation.js';
import { ScopeUnresolvedError } from '../../core/run-analysis/domain/scope.js';
import { getRunAnalysisService } from '../../core/run-analysis/RunAnalysisService.js';

const OWNER = Viewer.rogo('the customer a change request belongs to');

export const runAnalysisRouter: ExpressRouter = Router();

const CONVERSATION_STATUS: Record<ConversationRefusedError['code'], number> = {
  NOT_FOUND: 404,
  CLOSED: 409,
  OUTSIDE_CUSTOMER: 403,
  NO_AGENT: 409,
};

export async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ScopeUnresolvedError) {
      throw new HttpError(404, 'NO_RUN_RECORD', error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    if (error instanceof ConversationRefusedError) {
      throw new HttpError(CONVERSATION_STATUS[error.code], error.code, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

export function wireAnalysis(analysis: Analysis): RunAnalysisWire {
  return {
    id: analysis.id,
    state: analysis.state,
    analyst: analysis.analyst,
    kind: analysis.kind,
    question: analysis.question,
    answerText: analysis.answerText,
    answer: analysis.answer,
    evidence: analysis.evidence,
    error: analysis.error,
    changeRequestId: analysis.changeRequestId,
    conversationId: analysis.conversationId,
    recordIds: analysis.recordIds,
    model: analysis.model,
    harness: analysis.harness,
    costUsd: analysis.costUsd,
    durationMs: analysis.durationMs,
    createdAt: analysis.createdAt.toISOString(),
    endedAt: analysis.endedAt?.toISOString() ?? null,
  };
}

function wireConversation(conversation: Conversation): RunConversationWire {
  return {
    id: conversation.id,
    sessionKey: conversation.sessionKey,
    state: conversation.state,
    changeRequestId: conversation.changeRequestId,
    recordIds: conversation.recordIds,
    primer: conversation.primer,
    createdAt: conversation.createdAt.toISOString(),
    closedAt: conversation.closedAt?.toISOString() ?? null,
  };
}

// The customer a CR belongs to, through its repository; null for a CR that does not exist.
export async function customerOfCr(crId: string): Promise<string | null> {
  const [summary] = await getChangeRequestGateway().summaries([crId], OWNER);
  if (summary === undefined) return null;
  return getOrgDirectory().customerOfRepository(summary.repositoryId);
}

// Who asks: the authenticated actor, never a body field. A System asks for its own customer; a
// person for the CR's.
async function askerFor(actor: Actor, crId: string | null): Promise<Asker> {
  if (actor.kind === 'system') {
    if (actor.customerId === null) {
      throw new HttpError(403, 'OUTSIDE_CUSTOMER', `${actor.name} belongs to no customer`);
    }
    return { kind: 'system', systemId: actor.systemId, customerId: actor.customerId };
  }
  const customerId = crId === null ? null : await customerOfCr(crId);
  if (customerId === null) throw new HttpError(404, 'NOT_FOUND', `no change request ${crId ?? ''}`);
  return { kind: 'person', sub: actor.sub, customerId };
}

function param(req: Request, name: string): string {
  return new Map(Object.entries(req.params as Record<string, string>)).get(name) ?? '';
}

// ── a question and its answer ──

runAnalysisRouter.post(
  '/:crId/questions',
  allowsSystems({ changeRequest: (req) => param(req, 'crId') }),
  validate({ params: runCrParamSchema, body: askRunQuestionBodySchema }),
  async (req, res) => {
    const crId = param(req, 'crId');
    const body = req.body as AskRunQuestionBody;
    const asker = await askerFor(actorOf(req), crId);
    const analysis = await orHttp(() =>
      getRunAnalysisService().ask({ crIds: [crId], as: body.as }, body.question, asker, {
        ...(body.kind !== undefined && { kind: body.kind }),
      }),
    );
    res.status(202).json({ data: wireAnalysis(analysis) });
  },
);

// The answer: a System reads it only when the analysis is its own customer's, read from the
// analysis on the server, so it stays readable after its CR is gone.
runAnalysisRouter.get(
  '/questions/:analysisId',
  allowsSystems({
    customerOf: async (req) => {
      const analysis = await getRunAnalysisService().answerOf(param(req, 'analysisId'));
      return analysis?.customerId ?? null;
    },
  }),
  validate({ params: runAnalysisParamSchema }),
  async (req, res) => {
    const analysis = await getRunAnalysisService().answerOf(param(req, 'analysisId'));
    if (analysis === null) throw new HttpError(404, 'NOT_FOUND', 'no such analysis');
    res.json({ data: wireAnalysis(analysis) });
  },
);

// ── a conversation ──

runAnalysisRouter.post(
  '/:crId/conversations',
  validate({ params: runCrParamSchema, body: openRunConversationBodySchema }),
  async (req, res) => {
    const crId = param(req, 'crId');
    const body = req.body as OpenRunConversationBody;
    const asker = await askerFor(actorOf(req), crId);
    const conversation = await orHttp(() =>
      getRunAnalysisService().openConversation({ crIds: [crId], as: body.as }, asker, {
        ...(body.primer !== undefined && { primer: body.primer }),
      }),
    );
    res.status(201).json({ data: wireConversation(conversation) });
  },
);

runAnalysisRouter.get(
  '/conversations/:conversationId',
  validate({ params: runConversationParamSchema }),
  async (req, res) => {
    const id = param(req, 'conversationId');
    const service = getRunAnalysisService();
    const conversation = await service.conversation(id);
    if (conversation === null) throw new HttpError(404, 'NOT_FOUND', 'no such conversation');
    const analyses = await service.listAnalyses({ conversationId: id, limit: 200 });
    res.json({
      data: {
        conversation: wireConversation(conversation),
        analyses: analyses.toReversed().map((a) => wireAnalysis(a)),
      },
    });
  },
);

runAnalysisRouter.post(
  '/conversations/:conversationId/questions',
  validate({ params: runConversationParamSchema, body: tellRunConversationBodySchema }),
  async (req, res) => {
    const id = param(req, 'conversationId');
    const service = getRunAnalysisService();
    const conversation = await service.conversation(id);
    if (conversation === null) throw new HttpError(404, 'NOT_FOUND', 'no such conversation');
    const asker = await askerFor(actorOf(req), conversation.changeRequestId);
    const { question } = req.body as TellRunConversationBody;
    const analysis = await orHttp(() => service.tell(id, question, asker));
    res.status(202).json({ data: wireAnalysis(analysis) });
  },
);

runAnalysisRouter.delete(
  '/conversations/:conversationId',
  validate({ params: runConversationParamSchema }),
  async (req, res) => {
    const closed = await getRunAnalysisService().closeConversation(param(req, 'conversationId'));
    res.json({ data: { closed } });
  },
);

// The conversation's transcript, as a session's is served: the latest window, or everything after
// a cursor.
runAnalysisRouter.get(
  '/conversations/:conversationId/session/events',
  validate({ params: runConversationParamSchema }),
  async (req, res) => {
    const conversation = await getRunAnalysisService().conversation(param(req, 'conversationId'));
    if (conversation === null) throw new HttpError(404, 'NOT_FOUND', 'no such conversation');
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
