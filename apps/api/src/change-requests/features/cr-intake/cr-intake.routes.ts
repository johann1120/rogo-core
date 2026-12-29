// Change request intake over HTTP (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "API"), mounted at `/api/cr-intake`. Every route carries
// `customerId`; as in stage 1 it is a filter, not access control: an intake of
// another customer is not found.
//
// The live stream is the session's room, `agent-session:cr-intake:<id>`.

import {
  type IntakeAnswersBody,
  type IntakeApproveBody,
  type IntakeChangeAnswerBody,
  type IntakeCommentBody,
  type IntakeCustomerBody,
  type IntakeCustomerQuery,
  type IntakeListQuery,
  type IntakeMessageBody,
  type IntakeQuestionLevelBody,
  type IntakeShapeBody,
  intakeAnswerParamsSchema,
  intakeAnswersBodySchema,
  intakeApproveBodySchema,
  intakeChangeAnswerBodySchema,
  intakeCommentBodySchema,
  intakeCustomerBodySchema,
  intakeCustomerQuerySchema,
  intakeListQuerySchema,
  intakeMessageBodySchema,
  intakeParamsSchema,
  intakeQuestionLevelBodySchema,
  intakeShapeBodySchema,
  intakeVersionParamsSchema,
  type StartIntakeBody,
  sessionEventsQuerySchema,
  startIntakeBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { featureSessionKey } from '../../../agent-execution/core/domain/session-key.js';
import { getAgentSessionLog } from '../../../agent-execution/core/ports/AgentSessionLog.port.js';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { IntakeRefusedError } from '../../core/cr-intake/errors.js';
import { getIntakeService } from '../../core/cr-intake/IntakeService.js';
import { answerOf, intakeOfCustomer } from '../../core/cr-intake/intake-actions.js';
import { getIntakeStore } from '../../core/cr-intake/ports/IntakeStore.port.js';
import { intakeRunOf } from '../../core/cr-intake/run-state.js';
import { intakeProgress } from '../../core/cr-intake/trials.js';
import type { Intake } from '../../core/cr-intake/types.js';
import {
  serialiseComment,
  serialiseCreated,
  serialiseDecision,
  serialiseIntake,
  serialiseProposal,
  serialiseQuestion,
  toHttpError,
} from './http.js';

export const crIntakeRouter: ExpressRouter = Router();

function principalOf(req: Request): string | null {
  return actorId(actorOf(req));
}

// The path parameters, validated by each route's schema before its handler.
function idOf(req: Request): string {
  return (req.params as { id: string }).id;
}

// The intake, when it is the customer's (the check the agent interface's IntakeActions makes too).
const intakeOf = intakeOfCustomer;

export async function setIntakeQuestionLevel(
  intakeId: string,
  questionId: string,
  { customerId, level }: IntakeQuestionLevelBody,
  by: string,
) {
  const intake = await intakeOf(intakeId, customerId);
  return serialiseQuestion(
    await getIntakeStore().setQuestionLevel(intake.id, questionId, level, by),
  );
}

// Everything the workspace shows: the intake with its run (whether anything is working on it,
// _plans/intake-reruns-and-ask-about-intake.md 2.2), its latest proposal, the questions with their
// answers, the decisions, the comments and the change requests approving created.
async function detailOf(intake: Intake) {
  const store = getIntakeStore();
  const [proposal, questions, decisions, comments, created, run, { tried, refusedSubmits }] =
    await Promise.all([
      store.latestProposal(intake.id),
      store.questions(intake.id),
      store.decisions(intake.id),
      store.comments(intake.id),
      store.changeRequests(intake.id),
      intakeRunOf(intake),
      intakeProgress(intake.id),
    ]);
  return {
    intake: { ...serialiseIntake(intake), run },
    proposal: proposal === null ? null : serialiseProposal(proposal),
    questions: questions.map((row) => serialiseQuestion(row)),
    decisions: decisions.map((row) => serialiseDecision(row)),
    comments: comments.map((row) => serialiseComment(row)),
    changeRequests: created.map((row) => serialiseCreated(row)),
    refusedSubmits,
    ...(tried.length > 0 && { tried }),
  };
}

crIntakeRouter.post(
  '/intakes',
  validate({ body: startIntakeBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as StartIntakeBody;
      const intake = await getIntakeService().start(
        body.customerId,
        body.workItemId,
        principalOf(req),
        { purpose: body.purpose, ...(body.reason !== undefined && { reason: body.reason }) },
      );
      res.status(201).json({ data: serialiseIntake(intake) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.get(
  '/intakes',
  validate({ query: intakeListQuerySchema }),
  async (req, res, next) => {
    try {
      const query = req.query as unknown as IntakeListQuery;
      const intakes = await getIntakeStore().forWorkItem(query.workItemId);
      res.json({
        data: intakes
          .filter((i) => i.customerId === query.customerId)
          .map((row) => serialiseIntake(row)),
      });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The customer's open intakes, of every work item, in one read: the work
// items list marks the ones waiting for the person (chunk 4f). Before
// `/intakes/:id`, which would take `open` for an id.
crIntakeRouter.get(
  '/intakes/open',
  validate({ query: intakeCustomerQuerySchema }),
  async (req, res, next) => {
    try {
      const { customerId } = req.query as unknown as IntakeCustomerQuery;
      const open = (await viewerOf(res).can('work.view', { customerId }))
        ? await getIntakeStore().openForCustomer(customerId)
        : [];
      res.json({
        data: open.map(({ id, workItemId, number, status, verdict }) => ({
          id,
          workItemId,
          number,
          status,
          verdict,
        })),
      });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.get(
  '/intakes/:id',
  validate({ params: intakeParamsSchema, query: intakeCustomerQuerySchema }),
  async (req, res, next) => {
    try {
      const { customerId } = req.query as unknown as IntakeCustomerQuery;
      const intake = await intakeOf(idOf(req), customerId);
      res.json({ data: await detailOf(intake) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.get(
  '/intakes/:id/proposals/:version',
  validate({ params: intakeVersionParamsSchema, query: intakeCustomerQuerySchema }),
  async (req, res, next) => {
    try {
      const { customerId } = req.query as unknown as IntakeCustomerQuery;
      const intake = await intakeOf(idOf(req), customerId);
      const version = Number((req.params as { version: string }).version);
      const found = await getIntakeStore().proposalAt(intake.id, version);
      if (found === null) {
        throw new IntakeRefusedError(
          'INTAKE_NOT_FOUND',
          `intake ${String(intake.number)} has no version ${String(version)}`,
        );
      }
      res.json({ data: serialiseProposal(found) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/answers',
  validate({ params: intakeParamsSchema, body: intakeAnswersBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeAnswersBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().answer(
        intake.id,
        body.answers.map((a) => ({ questionId: a.questionId, answer: answerOf(a) })),
        principalOf(req),
      );
      res.status(204).end();
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.put(
  '/intakes/:id/answers/:questionId',
  validate({ params: intakeAnswerParamsSchema, body: intakeChangeAnswerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeChangeAnswerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const questionId = (req.params as { questionId: string }).questionId;
      await getIntakeService().changeAnswer(intake.id, questionId, body.answer, principalOf(req));
      const questions = await getIntakeStore().questions(intake.id);
      const question = questions.find((q) => q.id === questionId);
      res.json({ data: question === undefined ? null : serialiseQuestion(question) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.put(
  '/intakes/:id/questions/:questionId/level',
  validate({ params: intakeAnswerParamsSchema, body: intakeQuestionLevelBodySchema }),
  async (req, res, next) => {
    try {
      const { questionId } = req.params as { questionId: string };
      const body = req.body as IntakeQuestionLevelBody;
      res.json({
        data: await setIntakeQuestionLevel(idOf(req), questionId, body, actorId(actorOf(req))),
      });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/comments',
  validate({ params: intakeParamsSchema, body: intakeCommentBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCommentBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().comment(intake.id, body.anchor, body.text, principalOf(req));
      const comments = await getIntakeStore().comments(intake.id);
      const latest = comments.at(-1);
      res.status(201).json({ data: latest === undefined ? null : serialiseComment(latest) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/messages',
  validate({ params: intakeParamsSchema, body: intakeMessageBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeMessageBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().message(intake.id, body.text, principalOf(req));
      res.status(204).end();
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/skip',
  validate({ params: intakeParamsSchema, body: intakeMessageBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeMessageBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().skip(intake.id, body.text, principalOf(req));
      res.status(204).end();
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/approve',
  validate({ params: intakeParamsSchema, body: intakeApproveBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeApproveBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const created = await getIntakeService().approve(
        intake.id,
        { version: body.version, ...(body.titles !== undefined && { titles: body.titles }) },
        principalOf(req),
      );
      res.json({ data: created });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/continue-as-epic',
  validate({ params: intakeParamsSchema, body: intakeCustomerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCustomerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const next_ = await getIntakeService().continueAsEpic(intake.id, principalOf(req));
      res.json({ data: serialiseIntake(next_) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/close',
  validate({ params: intakeParamsSchema, body: intakeCustomerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCustomerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const closed = await getIntakeService().close(intake.id, principalOf(req));
      res.json({ data: serialiseIntake(closed) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/cancel',
  validate({ params: intakeParamsSchema, body: intakeCustomerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCustomerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().cancel(intake.id, principalOf(req));
      res.status(204).end();
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// "Run the analyst again" (2.4): an intake left drafting, reading or failed with nothing running.
crIntakeRouter.post(
  '/intakes/:id/rerun',
  validate({ params: intakeParamsSchema, body: intakeCustomerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCustomerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const rerun = await getIntakeService().rerun(intake.id, principalOf(req));
      res.json({ data: { ...serialiseIntake(rerun), run: await intakeRunOf(rerun) } });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The person decides the shape (3.4): "Keep as one change request" / one shape or the other. It
// records `D-shape` as theirs and runs the analyst again.
crIntakeRouter.post(
  '/intakes/:id/shape',
  validate({ params: intakeParamsSchema, body: intakeShapeBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeShapeBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      const decided = await getIntakeService().decideShape(intake.id, body.shape, principalOf(req));
      res.json({ data: { ...serialiseIntake(decided), run: await intakeRunOf(decided) } });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The session's transcript, as a CR ticket's is served: the latest window,
// or everything after a cursor. The live stream is the room
// `agent-session:cr-intake:<id>`.
crIntakeRouter.get(
  '/intakes/:id/session/events',
  validate({ params: intakeParamsSchema }),
  async (req, res, next) => {
    try {
      const query = req.query as { customerId?: string };
      const intake = await intakeOf(idOf(req), query.customerId ?? '');
      const parsed = sessionEventsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(400, 'INVALID_QUERY', '`since` and `limit` must be integers');
      }
      const { since, limit } = parsed.data;
      const key = featureSessionKey('cr-intake', intake.id);
      const log = getAgentSessionLog();
      const events =
        since === undefined
          ? await log.readLatest(key, limit ?? 200)
          : await log.readSince(key, since, limit);
      res.json({
        data: {
          ticketId: key,
          events,
          cursor: events.at(-1)?.seq ?? since ?? 0,
          hasMore: limit !== undefined && events.length === limit,
        },
      });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.get(
  '/intakes/:id/behind',
  validate({ params: intakeParamsSchema, query: intakeCustomerQuerySchema }),
  async (req, res, next) => {
    try {
      const { customerId } = req.query as unknown as IntakeCustomerQuery;
      const intake = await intakeOf(idOf(req), customerId);
      res.json({ data: await getIntakeService().behind(intake.id) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

crIntakeRouter.post(
  '/intakes/:id/resume',
  validate({ params: intakeParamsSchema, body: intakeCustomerBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as IntakeCustomerBody;
      const intake = await intakeOf(idOf(req), body.customerId);
      await getIntakeService().resume(intake.id, principalOf(req));
      res.status(204).end();
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// The intake that created a change request: the CR page's "from intake 1 of RQ-22".
crIntakeRouter.get(
  '/by-change-request/:id',
  validate({ params: intakeParamsSchema }),
  async (req, res, next) => {
    try {
      const intake = await getIntakeStore().byChangeRequest(idOf(req));
      res.json({ data: intake === null ? null : serialiseIntake(intake) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);
