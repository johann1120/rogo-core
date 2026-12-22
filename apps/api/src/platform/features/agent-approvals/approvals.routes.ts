// Agent approvals, a person's side (_plans/change-request-agent-interface.md, 2.3), mounted at
// `/api/agent-approvals` — what the link a gated tool answers with (`<WEB_ORIGIN>/approvals/<id>`)
// opens:
//
// - `GET /:id`: the request as the page shows it — the subject, the call in words, the args, the
//   reason, its status and, once decided, its outcome.
// - `POST /:id/approve` (empty body): claims the request atomically and runs the stored call once,
//   on the state it was made on. The answer is the request as it then stands and `changed`:
//     `approved`, `result.code: done` — the call ran;
//     `failed`, `result.code: stale` — the subject moved since the request; nothing was done;
//     `failed`, `result.code: failed` — the call did not complete; `result.effect` says what did;
//     `claimed` — the call's outcome could not be told; recovery finishes it.
//   A request that is no longer pending (decided, withdrawn, expired, or claimed by a concurrent
//   approve) is returned as it stands with `changed: false`: approving twice runs once.
// - `POST /:id/reject` (empty body): only while pending; otherwise the same no-op.
//
// A person's only: none declares `allowsSystems()`, so the default deny refuses a System
// `SYSTEM_NOT_ALLOWED` (403) — an agent never approves its own request. Withdrawing is the
// requester's act, through its tool (`withdraw_request`); a person rejects instead. People are not
// scoped to customers yet (R45), so any signed-in person may decide any request.

import {
  type ApprovalDecisionResult,
  type ApprovalRequestWire,
  approvalDecisionBodySchema,
  idParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorId, type PersonActor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  ApprovalForbiddenError,
  ApprovalNotFoundError,
  type ApprovalService,
  ApprovalUnknownToolError,
  getApprovalService,
} from '../../core/agent-approvals/ApprovalService.js';
import { ApprovalStaleError } from '../../core/agent-approvals/executors.js';
import { actorOf } from '../middleware/actor.js';
import { validate } from '../middleware/validate.js';
import { viewerOf } from '../middleware/viewer.js';

export const agentApprovalsRouter: ExpressRouter = Router();

// The default deny keeps Systems out; a request with no person is refused the same way.
function personOf(req: Request): PersonActor {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor;
}

// The service's refusals as HTTP. A stale subject is normally an outcome (`failed`, `stale`), not
// a refusal; should one escape the service it is a 409 too.
function toHttp(error: unknown): unknown {
  if (error instanceof ApprovalNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof ApprovalForbiddenError) {
    return new HttpError(403, 'FORBIDDEN', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof ApprovalUnknownToolError) {
    return new HttpError(409, 'UNKNOWN_TOOL', error.message, undefined, {
      retriable: true,
      remediation: 'nothing was claimed; try again once the api that registers this tool is up',
      cause: error,
    });
  }
  if (error instanceof ApprovalStaleError) {
    return new HttpError(
      409,
      error.code,
      error.message,
      { expected: error.expected, actual: error.actual },
      {
        retriable: false,
        cause: error,
      },
    );
  }
  return error;
}

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toHttp(error);
  }
}

function decided(
  service: ApprovalService,
  decision: Awaited<ReturnType<ApprovalService['approve']>>,
): ApprovalDecisionResult {
  return { request: service.view(decision.request), changed: decision.changed };
}

agentApprovalsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  personOf(req);
  const { id } = req.params as { id: string };
  const service = getApprovalService();
  const request = await service.get(id);
  if (request === null) throw toHttp(new ApprovalNotFoundError(id));
  const data: ApprovalRequestWire = service.view(request);
  res.json({ data });
});

agentApprovalsRouter.post(
  '/:id/approve',
  validate({ params: idParamSchema, body: approvalDecisionBodySchema.optional() }),
  async (req, res) => {
    const person = personOf(req);
    const { id } = req.params as { id: string };
    const service = getApprovalService();
    const decision = await orHttp(() => service.approve(id, actorId(person), viewerOf(res)));
    res.json({ data: decided(service, decision) });
  },
);

agentApprovalsRouter.post(
  '/:id/reject',
  validate({ params: idParamSchema, body: approvalDecisionBodySchema.optional() }),
  async (req, res) => {
    const person = personOf(req);
    const { id } = req.params as { id: string };
    const service = getApprovalService();
    const decision = await orHttp(() => service.reject(id, actorId(person)));
    res.json({ data: decided(service, decision) });
  },
);
