// The bench run API (_plans/post-deploy-bench.md 3.2; Notes, "Bench run API contract"), at
// `/api/dev/bench/runs` on every stack but production — where it is not mounted, so it is a 404.
// rogo-admin starts the post-deploy suites here after a develop deploy, polls the run, reads its
// report and cancels it when a newer deploy supersedes it; a person reaches the same runner through
// the `bench_*` tools.
//
//   POST /runs               { suite, idempotencyKey, buildId?, sha?, digests?, profile?, label?,
//                              requiredBy? } → 201 { run } (new) | 200 { run } (same key). Never
//                              409: a second run is `queued`.
//   GET  /runs?limit&status  { runs } newest first
//   GET  /runs/:id           { run }
//   GET  /runs/:id/report    { json, markdown } (each null until written)
//   POST /runs/:id/cancel    { reason?: superseded | cancelled } → { run }; idempotent on a finished
//                            run.
//
// Who: `Authorization: Bearer <ROGO_BENCH_TOKEN>` (the admin's per-instance setting), checked in
// constant time before the api's own auth runs — or else a person through that auth: `rogo.view`
// to read, `rogo.admin` to start or cancel. A System is refused. Mounted by `server.ts` ahead of the
// api router (as `/api/debug/agent-trace` is), because the token is no Auth0 JWT.

import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import {
  type BenchStartBody,
  benchCancelBodySchema,
  benchListQuerySchema,
  benchStartBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type RequestHandler, Router } from 'express';
import type { z } from 'zod';
import {
  decisionFor,
  getGrants,
  recordDecision,
} from '../../../organization/core/ports/Grants.port.js';
import { actorMiddleware, actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { bearerOf } from '../../../shared/core/domain/dev-person.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  BenchRunRefusedError,
  type BenchRuns,
  findBenchRuns,
} from '../../core/bench/runs/bench-runs.js';

/** Whether `presented` is the bench token; never true when no token is configured. */
export function isBenchToken(presented: string | undefined, token: string | undefined): boolean {
  if (token === undefined || token === '' || presented === undefined) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const forbidden = (message: string): HttpError =>
  new HttpError(403, 'FORBIDDEN', message, undefined, { retriable: false });

/**
 * The bench token, or a person through the api's auth with the permission the method needs.
 * `auth` is the api's own (Auth0, or the dev bypass).
 */
export function benchAccess(auth: RequestHandler, token: string | undefined): RequestHandler {
  return (req, res, next) => {
    if (isBenchToken(bearerOf(req.header('authorization')), token)) {
      next();
      return;
    }
    const permission = req.method === 'GET' ? 'rogo.view' : 'rogo.admin';
    const checkPerson = (): void => {
      const actor = actorOf(req);
      if (actor.kind !== 'person') {
        next(forbidden('a bench run is started by its token or a person'));
        return;
      }
      getGrants()
        .read(actor.sub)
        .then((view) => decisionFor(view, permission, 'everything'))
        .then(
          (allowed) => {
            recordDecision(allowed, actor.personId, permission);
            next(allowed === 200 ? undefined : forbidden(`${permission} is needed`));
          },
          (error: unknown) => {
            next(
              Object.assign(new Error('Permissions unavailable', { cause: error }), {
                statusCode: recordDecision(503, actor.personId, permission),
              }),
            );
          },
        );
    };
    // Express handlers answer through `next`; what they return is not awaited.
    // eslint-disable-next-line sonarjs/void-use
    void auth(req, res, (authError?: unknown) => {
      if (authError !== undefined && authError !== null) {
        next(authError);
        return;
      }
      // eslint-disable-next-line sonarjs/void-use
      void actorMiddleware(req, res, (actorError?: unknown) => {
        if (actorError !== undefined && actorError !== null) {
          next(actorError);
          return;
        }
        checkPerson();
      });
    });
  };
}

function runs(): BenchRuns {
  const found = findBenchRuns();
  if (found === null) {
    throw new HttpError(404, 'NOT_FOUND', 'no bench on this stack', undefined, {
      retriable: false,
    });
  }
  return found;
}

const noRun = (id: string): HttpError =>
  new HttpError(404, 'NOT_FOUND', `no bench run ${id}`, undefined, { retriable: false });

export const benchRunsRouter: ExpressRouter = Router();

benchRunsRouter.post('/runs', validate({ body: benchStartBodySchema }), async (req, res) => {
  const body = req.body as BenchStartBody;
  try {
    const { run, created } = await runs().start({
      suite: body.suite,
      idempotencyKey: body.idempotencyKey,
      ...(body.buildId !== undefined && { buildId: body.buildId }),
      ...(body.sha !== undefined && { sha: body.sha }),
      ...(body.digests !== undefined && { digests: body.digests }),
      ...(body.profile !== undefined && { profile: body.profile }),
      ...(body.label !== undefined && { label: body.label }),
      requiredBy: body.requiredBy ?? 'admin',
    });
    res.status(created ? 201 : 200).json({ run });
  } catch (error) {
    if (error instanceof BenchRunRefusedError) {
      throw new HttpError(400, 'VALIDATION_FAILED', error.message, undefined, { retriable: false });
    }
    throw error;
  }
});

benchRunsRouter.get('/runs', validate({ query: benchListQuerySchema }), async (req, res) => {
  const query = req.query as unknown as z.infer<typeof benchListQuerySchema>;
  res.json({
    runs: await runs().list({
      limit: query.limit,
      ...(query.status !== undefined && { status: query.status }),
    }),
  });
});

benchRunsRouter.get('/runs/:id', async (req, res) => {
  const id = req.params.id;
  const run = await runs().get(id);
  if (run === null) throw noRun(id);
  res.json({ run });
});

benchRunsRouter.get('/runs/:id/report', async (req, res) => {
  const id = req.params.id;
  const report = await runs().report(id);
  if (report === null) throw noRun(id);
  res.json(report);
});

// The body is optional: a bare POST cancels.
benchRunsRouter.post('/runs/:id/cancel', async (req, res) => {
  const id = req.params.id;
  const body = benchCancelBodySchema.safeParse(req.body ?? {});
  if (!body.success) {
    throw new HttpError(400, 'VALIDATION_FAILED', 'reason is superseded or cancelled', undefined, {
      retriable: false,
    });
  }
  const run = await runs().cancel(id, body.data.reason);
  if (run === null) throw noRun(id);
  res.json({ run });
});
