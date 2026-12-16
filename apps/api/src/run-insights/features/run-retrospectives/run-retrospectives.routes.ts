// The Run Retrospective Service's people's routes (_plans/cr-retro/run-retrospective-service.md,
// "Routes"), mounted at `/api/change-requests/:id/run-retrospectives`, before the change request
// routes: a CR's retrospectives page, and running a type — by hand, or picked from the offer on a
// failed or cancelled CR. Systems are refused here (default deny); theirs are under
// `/api/run-retrospectives`.

import {
  type FindingDecidedWire,
  type FindingDecisionBody,
  type FindingProposalBody,
  findingDecisionBodySchema,
  findingProposalBodySchema,
  type RetrospectiveFeedQuery,
  type RetrospectiveFeedWire,
  type RetrospectiveFollowUpBody,
  type RetrospectiveFollowUpRefWire,
  type RunRetrospectiveBody,
  type RunRetrospectivesPageWire,
  type RunRetrospectiveWire,
  retrospectiveFeedQuerySchema,
  retrospectiveFollowUpBodySchema,
  retrospectiveOfCrParamSchema,
  retrospectiveParamSchema,
  retrospectivesCrParamSchema,
  runFindingParamSchema,
  runRetrospectiveBodySchema,
  type SystemFindingDecisionBody,
  type SystemRetrospectiveBody,
  systemFindingDecisionBodySchema,
  systemRetrospectiveBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId, type SystemActor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { ScopeUnresolvedError } from '../../core/run-analysis/domain/scope.js';
import type { ProposalDraft } from '../../core/run-retrospectives/domain.js';
import {
  type Decided,
  getFindingDecisions,
} from '../../core/run-retrospectives/FindingDecisions.js';
import {
  type FollowUpRef,
  getRunRetrospectiveService,
  type RetrospectiveRefusal,
  RetrospectiveRefusedError,
  type RetrospectivesPage,
  type RetrospectiveView,
} from '../../core/run-retrospectives/RunRetrospectiveService.js';

export const crRunRetrospectivesRouter: ExpressRouter = Router({ mergeParams: true });

const STATUS: Record<RetrospectiveRefusal, number> = {
  NOT_FOUND: 404,
  UNKNOWN_TYPE: 422,
  NO_RECORD: 409,
  NOT_OFFERED: 409,
  OUTSIDE_CUSTOMER: 403,
  NOT_FINISHED: 409,
  DECIDED_NOT_NOW: 409,
  ALREADY_ACCEPTED: 409,
  NO_ROGO_REPOSITORY: 409,
  NOT_PROPOSED: 403,
  WORK_ITEM_NOT_FOUND: 422,
  FIXED_IN_REQUIRED: 422,
  DECIDED_FIXED: 409,
  PERSON_ONLY: 403,
};

// A conversation's refusals, by their code (the Run Analysis Service raises them).
const CONVERSATION_STATUS = new Map([
  ['NOT_FOUND', 404],
  ['CLOSED', 409],
  ['OUTSIDE_CUSTOMER', 403],
  ['NO_AGENT', 409],
]);

export async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RetrospectiveRefusedError) {
      throw new HttpError(STATUS[error.code], error.code, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    if (error instanceof ScopeUnresolvedError) {
      throw new HttpError(409, 'NO_RECORD', error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    const code = (error as { code?: unknown; name?: unknown } | null) ?? {};
    const status = typeof code.code === 'string' ? CONVERSATION_STATUS.get(code.code) : undefined;
    if (
      code.name === 'ConversationRefusedError' &&
      status !== undefined &&
      error instanceof Error
    ) {
      throw new HttpError(status, String(code.code), error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

export function wireFollowUpRef(ref: FollowUpRef): RetrospectiveFollowUpRefWire {
  return { ...ref };
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export function wireRetrospective(
  view: RetrospectiveView,
  changeRequestId: string,
): RunRetrospectiveWire {
  return {
    id: view.id,
    changeRequestId,
    typeId: view.typeId,
    title: view.title,
    trigger: view.trigger,
    requestedBy: view.requestedBy,
    note: view.note,
    onSnapshot: view.onSnapshot,
    recordId: view.recordId,
    state: view.state,
    synopsis: view.synopsis,
    failure: view.failure,
    cost: view.cost,
    analysisId: view.analysisId,
    createdAt: view.createdAt.toISOString(),
    endedAt: iso(view.endedAt),
    findings: view.findings.map((f) => ({
      id: f.findingId,
      fingerprint: f.fingerprint,
      category: f.category,
      target: f.target,
      severity: f.severity,
      step: f.step,
      key: f.key,
      title: f.title,
      suggestion: f.suggestion,
      evidence: f.evidence,
      decision: f.decision,
      accepted: f.accepted,
      fixedIn: f.fixedIn,
      decidedAt: iso(f.decidedAt),
      decidedBy: f.decidedBy,
      decisionNote: f.decisionNote,
      workItemId: f.workItemId,
      workItemRef: f.workItemRef,
      filing: f.filing,
      filingError: f.filingError,
      seenInCrs: f.seenInCrs,
      scopeDecision: f.scopeDecision,
      scopeDecisionAt: iso(f.scopeDecisionAt),
      scopeWorkItemId: f.scopeWorkItemId,
      scopeWorkItemRef: f.scopeWorkItemRef,
      scopeFixedIn: f.scopeFixedIn,
      scopeFixedAt: iso(f.scopeFixedAt),
      raisedAfterFix: f.raisedAfterFix,
      canAccept: f.canAccept,
      proposals: f.proposalsList.map((p) => ({
        id: p.id,
        proposer: p.proposer,
        rationale: p.rationale,
        draft: p.draft,
        createdAt: p.createdAt.toISOString(),
      })),
    })),
    followUps: view.followUps.map((f) => ({
      seq: f.seq,
      askedBy: f.askedBy,
      analysisId: f.analysisId,
      conversationId: f.conversationId,
      question: f.question,
      state: f.state,
      answer: f.answer,
      citationsChecked: f.citationsChecked,
      error: f.error,
      createdAt: f.createdAt.toISOString(),
      endedAt: iso(f.endedAt),
    })),
  };
}

function wirePage(page: RetrospectivesPage): RunRetrospectivesPageWire {
  return {
    changeRequestId: page.changeRequestId,
    crStatus: page.crStatus,
    record: page.record,
    types: page.types,
    offer: page.offer,
    retrospectives: page.retrospectives.map((r) => wireRetrospective(r, page.changeRequestId)),
  };
}

// ── a CR's page, and running a type ──

crRunRetrospectivesRouter.get(
  '/',
  validate({ params: retrospectivesCrParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const page = await orHttp(() => getRunRetrospectiveService().page(id));
    res.json({ data: wirePage(page) });
  },
);

crRunRetrospectivesRouter.post(
  '/',
  validate({ params: retrospectivesCrParamSchema, body: runRetrospectiveBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as RunRetrospectiveBody;
    const service = getRunRetrospectiveService();
    const created = await orHttp(() =>
      service.request(
        id,
        body.typeId,
        { kind: 'person', id: actorId(actorOf(req)) },
        body.offered ? 'offered' : 'manual',
        body.note,
      ),
    );
    res.status(201).json({ data: wireRetrospective(await service.view(created), id) });
  },
);

// ── a person's follow-up question ──

// Told in the retrospective's conversation; the answer streams on its session key. The
// retrospective must be the CR's in the path.
crRunRetrospectivesRouter.post(
  '/:retroId/follow-ups',
  validate({ params: retrospectiveOfCrParamSchema, body: retrospectiveFollowUpBodySchema }),
  async (req, res) => {
    const { id, retroId } = req.params as { id: string; retroId: string };
    const { question } = req.body as RetrospectiveFollowUpBody;
    const service = getRunRetrospectiveService();
    const retrospective = await service.get(retroId);
    if (retrospective?.changeRequestId !== id) {
      throw new HttpError(404, 'NOT_FOUND', `no retrospective ${retroId} of this change request`);
    }
    const actor = actorOf(req);
    const ref = await orHttp(() => service.followUp(retroId, question, { sub: actorId(actor) }));
    res.status(201).json({ data: wireFollowUpRef(ref) });
  },
);

// ── a finding: a person decides, a bot proposes ──

export const runFindingsRouter: ExpressRouter = Router();

export function wireDecided(decided: Decided): FindingDecidedWire {
  return {
    findingId: decided.decision.findingId,
    decision: decided.decision.decision,
    decidedBy: decided.decision.decidedBy,
    decidedAt: decided.decision.createdAt.toISOString(),
    fixedIn: decided.decision.fixedIn,
    workItemId: decided.workItemId,
    workItemRef: decided.workItemRef,
    filed: decided.filed,
    filingError: decided.filingError,
  };
}

function systemOf(req: Request): SystemActor & { customerId: string } {
  const actor = actorOf(req);
  if (actor.kind !== 'system' || actor.customerId === null) {
    throw new HttpError(403, 'SYSTEMS_ONLY', 'This route is for a customer’s System', undefined, {
      retriable: false,
    });
  }
  return { ...actor, customerId: actor.customerId };
}

const findingCustomer = (req: Request) =>
  getFindingDecisions().customerOf((req.params as { findingId: string }).findingId);
async function retrospectiveCustomer(req: Request): Promise<string | null> {
  const { retroId } = req.params as { retroId: string };
  const retrospective = await getRunRetrospectiveService().get(retroId);
  return retrospective?.customerId ?? null;
}

// A uuid the body names, read before it is validated: anything else is the nil uuid, which names
// no change request and is refused like another customer's.
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
function bodyUuid(req: Request, field: string): string {
  const value = new Map(Object.entries((req.body ?? {}) as Record<string, unknown>)).get(field);
  return typeof value === 'string' && UUID.test(value)
    ? value
    : '00000000-0000-0000-0000-000000000000';
}

// A bot's draft, without the fields it left out.
function draftOf(draft: FindingProposalBody['draft']): ProposalDraft {
  return Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined));
}

// A person's decision: accept, not now, reconsider a "not now", or fixed in a commit or CR
// (`fixedIn`). Systems are refused.
runFindingsRouter.post(
  '/:findingId/decision',
  validate({ params: runFindingParamSchema, body: findingDecisionBodySchema }),
  async (req, res) => {
    const { findingId } = req.params as { findingId: string };
    const body = req.body as FindingDecisionBody;
    const sub = actorId(actorOf(req));
    const decided = await orHttp(() =>
      getFindingDecisions().decide(findingId, { sub }, body.decision, body.note, body.fixedIn),
    );
    res.status(201).json({ data: wireDecided(decided) });
  },
);

// A person's decision a bot was told (_plans/cr-retro/improvement-bot.md, 3.3;
// rule.bot-files-only-on-approval): for the System that proposed on the finding, with who approved
// it; an accept links the work item the System filed. People decide at `/decision`.
runFindingsRouter.post(
  '/:findingId/decisions',
  allowsSystems({ customerOf: findingCustomer }),
  validate({ params: runFindingParamSchema, body: systemFindingDecisionBodySchema }),
  async (req, res) => {
    const { findingId } = req.params as { findingId: string };
    const body = req.body as SystemFindingDecisionBody;
    const system = systemOf(req);
    const actor = actorOf(req);
    const name = actor.kind === 'system' ? actor.name : system.systemId;
    const decided = await orHttp(() =>
      getFindingDecisions().decideFor({ ...system, name }, findingId, {
        decision: body.decision,
        approvedBy: body.approvedBy,
        ...(body.workItemId !== undefined && { workItemId: body.workItemId }),
        ...(body.note !== undefined && { note: body.note }),
      }),
    );
    res.status(201).json({ data: wireDecided(decided) });
  },
);

// "File it": an accept whose filing did not finish, filed when a person asks.
runFindingsRouter.post(
  '/:findingId/decision/file',
  validate({ params: runFindingParamSchema }),
  async (req, res) => {
    const { findingId } = req.params as { findingId: string };
    const decided = await orHttp(() => getFindingDecisions().fileAccepted(findingId));
    res.json({ data: wireDecided(decided) });
  },
);

// A bot's proposal, for its own customer's finding only: the owner is read from the finding.
runFindingsRouter.post(
  '/:findingId/proposals',
  allowsSystems({ customerOf: findingCustomer }),
  validate({ params: runFindingParamSchema, body: findingProposalBodySchema }),
  async (req, res) => {
    const { findingId } = req.params as { findingId: string };
    const body = req.body as FindingProposalBody;
    const system = systemOf(req);
    const proposal = await orHttp(() =>
      getFindingDecisions().propose(findingId, system, body.rationale, draftOf(body.draft)),
    );
    res.status(201).json({
      data: {
        id: proposal.id,
        findingId: proposal.findingId,
        retrospectiveId: proposal.retrospectiveId,
        proposer: proposal.proposer,
        rationale: proposal.rationale,
        draft: proposal.draft,
        createdAt: proposal.createdAt.toISOString(),
      },
    });
  },
);

// ── the bots' routes ──

export const runRetrospectivesRouter: ExpressRouter = Router();

// Rows newer than this are held back, so a slower transaction's lower `seq` is never skipped.
const FEED_SETTLE_MS = 5000;

// What changed for a customer, after the cursor: finished, answered, proposed, decided. The
// route's and the bots' toolset's `retro_feed`.
export async function feedFor(
  customerId: string,
  after: number,
  limit: number,
): Promise<RetrospectiveFeedWire> {
  const changes = await getRunRetrospectiveService().changes({
    customerId,
    after,
    limit,
    settledBefore: new Date(Date.now() - FEED_SETTLE_MS),
  });
  return {
    changes: changes.map((c) => ({
      seq: c.seq,
      retrospectiveId: c.retrospectiveId,
      changeRequestId: c.changeRequestId,
      findingId: c.findingId,
      change: c.change,
      createdAt: c.createdAt.toISOString(),
    })),
    next: changes.at(-1)?.seq ?? after,
  };
}

runRetrospectivesRouter.get(
  '/',
  allowsSystems(),
  validate({ query: retrospectiveFeedQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as RetrospectiveFeedQuery;
    res.json({ data: await feedFor(query.customerId, query.after, query.limit) });
  },
);

// A System runs a type on a CR of its customer (_plans/cr-retro/improvement-bot.md, 3.1): the
// automatic retrospective of a completed CR when its type runs by itself (200), else a new one run
// by hand (201). The CR's customer is read on the server.
runRetrospectivesRouter.post(
  '/',
  allowsSystems({ changeRequest: (req) => bodyUuid(req, 'changeRequestId') }),
  validate({ body: systemRetrospectiveBodySchema }),
  async (req, res) => {
    const body = req.body as SystemRetrospectiveBody;
    const system = systemOf(req);
    const service = getRunRetrospectiveService();
    const { retrospective, created } = await orHttp(() =>
      service.runFor(
        body.changeRequestId,
        body.typeId,
        { kind: 'system', id: system.systemId },
        system.customerId,
      ),
    );
    res
      .status(created ? 201 : 200)
      .json({ data: wireRetrospective(await service.view(retrospective), body.changeRequestId) });
  },
);

runRetrospectivesRouter.get(
  '/:retroId',
  allowsSystems({ customerOf: retrospectiveCustomer }),
  validate({ params: retrospectiveParamSchema }),
  async (req, res) => {
    const { retroId } = req.params as { retroId: string };
    const service = getRunRetrospectiveService();
    const retrospective = await service.get(retroId);
    if (retrospective === null) throw new HttpError(404, 'NOT_FOUND', 'no such retrospective');
    res.json({
      data: wireRetrospective(await service.view(retrospective), retrospective.changeRequestId),
    });
  },
);

// A bot's follow-up question: answered in the background; read it at
// `GET /api/runs/questions/:analysisId`.
runRetrospectivesRouter.post(
  '/:retroId/follow-ups',
  allowsSystems({ customerOf: retrospectiveCustomer }),
  validate({ params: retrospectiveParamSchema, body: retrospectiveFollowUpBodySchema }),
  async (req, res) => {
    const { retroId } = req.params as { retroId: string };
    const { question } = req.body as RetrospectiveFollowUpBody;
    const system = systemOf(req);
    const ref = await orHttp(() => getRunRetrospectiveService().ask(retroId, question, system));
    res.status(202).json({ data: wireFollowUpRef(ref) });
  },
);
