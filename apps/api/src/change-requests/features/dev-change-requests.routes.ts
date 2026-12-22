// `POST /api/dev/change-requests` — a change request made the way change
// request intake makes one, with no intake to run
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4c). Mounted
// outside production only, like `/api/dev/seeds`.
//
// From 4c a CR cannot start without an intake result, and every CR is made
// from one. The API e2e specs, `cr:drive` and `reliability-agent` make theirs
// here: the create body they always sent, an intake result (the Null intake's
// minimal assessment unless they bring one), the agents they pin at the CR's
// scope, and `start` to start it in the same call. It goes through
// `ChangeRequestGateway`, so a CR made here is made exactly as intake makes
// one.
//
// `POST /api/dev/change-requests/:id/start` starts a draft made anywhere — the
// unseeded cr:test run's, from its intake's approval — through the chain as
// the start route does, but exempt from the overlap hold
// (_plans/functional-areas/functional-area-hierarchy.md, 1.8 and 5.3): a test
// run starts whatever else is open on the rig. Both starts here are exempt;
// their change requests still count as started work for every other start.

import { randomUUID } from 'node:crypto';

import {
  type DevCreateChangeRequestBody,
  devCreateChangeRequestBodySchema,
  idParamSchema,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { viewerOf } from '../../platform/features/middleware/viewer.js';
import { withRunContext } from '../../run-context.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { HttpError, notFound } from '../../shared/features/_shared/httpErrors.js';
import { serialiseChangeRequest } from '../../shared/features/_shared/serialise.js';
import { getWorkItemChangeRequests } from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { nullRequestIntakePayload } from '../core/activities/request-intake/null-payload.js';
import { getChangeRequestGateway } from '../core/ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { toHttpError } from './errors.js';

export const devChangeRequestsRouter: ExpressRouter = Router();

devChangeRequestsRouter.post(
  '/',
  validate({ body: devCreateChangeRequestBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as DevCreateChangeRequestBody;
      const intakeResult = submitAssessmentSchema.safeParse(
        body.intakeResult ?? nullRequestIntakePayload('minimal'),
      );
      if (!intakeResult.success) {
        throw new HttpError(
          422,
          'INVALID_INTAKE_RESULT',
          'intakeResult is not an intake result every step after intake can read',
          intakeResult.error.issues,
        );
      }
      const createdBy = actorId(actorOf(req));
      const gateway = getChangeRequestGateway();
      const created = await gateway.createWithIntake({
        repositoryId: body.repositoryId,
        title: body.title,
        requirements: body.requirements,
        ...(body.description != null && { description: body.description }),
        ...(body.kind !== undefined && { kind: body.kind }),
        areaIds: body.areas ?? [],
        intakeResult: intakeResult.data,
        origin: { feature: 'dev', id: randomUUID(), key: 'C1' },
        ...(body.assignments !== undefined && { assignments: body.assignments }),
        ...(body.targetBranch !== undefined && { targetBranch: body.targetBranch }),
        ...(body.autoMerge !== undefined && { autoMerge: body.autoMerge }),
        createdBy,
      });
      // Its row exists: the rest of the request in its frame (run-logging 0.3).
      await withRunContext({ changeRequestId: created.id }, async () => {
        // A dev CR has no work item: nothing to carry, straight to the CR workflow, exempt.
        const started =
          body.start === true
            ? await gateway.start(created.id, { by: actorOf(req), exempt: true })
            : null;
        const cr = await getChangeRequestService().findById(created.id);
        if (!cr) throw new Error(`change request ${created.id} vanished after creation`);
        res.status(201).json({
          data: serialiseChangeRequest(cr),
          ...(started !== null && {
            workflowId: started.workflowId,
            correlationId: started.correlationId,
          }),
        });
      });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Starts a draft as `POST /api/change-requests/:id/start` does — through the chain when it has a
// work item, its notes carried — with no overlap hold. 202 with the workflow's ids.
devChangeRequestsRouter.post(
  '/:id/start',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const cr = await getChangeRequestService().findById(id);
      if (!cr) throw notFound('ChangeRequest', id);
      const { workflowId, correlationId } = await getWorkItemChangeRequests().startLinked(
        id,
        {
          by: actorOf(req),
          exempt: true,
        },
        viewerOf(res),
      );
      res.status(202).json({ workflowId, correlationId });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);
