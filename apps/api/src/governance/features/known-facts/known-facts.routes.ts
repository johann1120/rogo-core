// The known facts on the change request page (verified-review-cycle 10.1, 10.3;
// `_docs/features/known-facts.md`):
//
//   GET  /api/known-facts?changeRequestId=<id>   the facts proposed from that change request's
//                                                refuted claims, and those its runs flagged for
//                                                retirement — in every status
//   POST /api/known-facts/:id/decision           a person accepts or declines a proposed fact,
//                                                its statement and area corrected or as proposed
//   POST /api/known-facts/:id/retirement         a person retires a flagged fact, or keeps it
//
// The decisions are a person's alone: a System is refused (403), as the default deny would. A
// transition the fact's state does not allow is a 409 naming why (`KnownFactRefusedError`); a
// fact moved onto an identity another fact holds, too.

import {
  type KnownFactDecisionBody,
  type KnownFactRetirementBody,
  type KnownFactsQuery,
  knownFactDecisionBodySchema,
  knownFactRetirementBodySchema,
  knownFactsQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  type KnownFactActor,
  KnownFactNotFoundError,
  KnownFactRefusedError,
  type KnownFactsService,
  knownFacts,
  wireOf,
} from '../../core/known-facts/index.js';
import { KnownFactIdentityTakenError } from '../../core/ports/KnownFacts.port.js';

export const knownFactsRouter: ExpressRouter = Router();

const factIdParamSchema = z.object({ id: z.uuid() });

function serviceOrThrow(): KnownFactsService {
  const service = knownFacts();
  if (service === null) {
    throw new HttpError(503, 'NOT_WIRED', 'The known-fact store is not wired');
  }
  return service;
}

// The default deny keeps Systems out; a request with no person is refused the same way.
function personOf(req: Request): KnownFactActor {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not decide a known fact`);
  }
  return { kind: 'person', userId: actor.sub };
}

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof KnownFactNotFoundError) {
      throw new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
    }
    if (error instanceof KnownFactRefusedError) {
      throw new HttpError(409, 'KNOWN_FACT_REFUSED', error.message, { code: error.refusal.code });
    }
    if (error instanceof KnownFactIdentityTakenError) {
      throw new HttpError(409, 'KNOWN_FACT_EXISTS', error.message);
    }
    throw error;
  }
}

export async function knownFactsOf(changeRequestId: string) {
  const facts = await serviceOrThrow().forChangeRequest(changeRequestId);
  return facts.map((fact) => wireOf(fact));
}

export async function decideKnownFact(
  id: string,
  actor: KnownFactActor,
  body: KnownFactDecisionBody,
) {
  return wireOf(await orHttp(() => serviceOrThrow().decide(id, actor, body)));
}

export async function retireKnownFact(
  id: string,
  actor: KnownFactActor,
  { decision }: KnownFactRetirementBody,
) {
  return wireOf(await orHttp(() => serviceOrThrow().decideRetirement(id, actor, decision)));
}

knownFactsRouter.get('/', validate({ query: knownFactsQuerySchema }), async (req, res) => {
  const { changeRequestId } = req.query as unknown as KnownFactsQuery;
  res.json({ data: await knownFactsOf(changeRequestId) });
});

knownFactsRouter.post(
  '/:id/decision',
  validate({ params: factIdParamSchema, body: knownFactDecisionBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as KnownFactDecisionBody;
    res.json({ data: await decideKnownFact(id, personOf(req), body) });
  },
);

knownFactsRouter.post(
  '/:id/retirement',
  validate({ params: factIdParamSchema, body: knownFactRetirementBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as KnownFactRetirementBody;
    res.json({ data: await retireKnownFact(id, personOf(req), body) });
  },
);
