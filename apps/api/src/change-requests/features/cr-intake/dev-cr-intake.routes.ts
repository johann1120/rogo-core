// `POST /api/dev/cr-intake/intakes` — an intake started with the agents the
// harness names (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "API"). Mounted outside production only, like the other dev
// routes: `cr_intake` runs on the agent its assignment names, and approve pins
// every change request it creates to the others at the CR's own scope, in the
// transaction that creates it. Nothing at repository scope or above changes.

import {
  type DevIntakeApproveBody,
  type DevStartIntakeBody,
  devIntakeApproveBodySchema,
  devStartIntakeBodySchema,
  intakeParamsSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { IntakeRefusedError } from '../../core/cr-intake/errors.js';
import { getIntakeService } from '../../core/cr-intake/IntakeService.js';
import { getIntakeStore } from '../../core/cr-intake/ports/IntakeStore.port.js';
import { serialiseIntake, toHttpError } from './http.js';

export const devCrIntakeRouter: ExpressRouter = Router();

devCrIntakeRouter.post(
  '/intakes',
  validate({ body: devStartIntakeBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as DevStartIntakeBody;
      const by = actorId(actorOf(req));
      const intake = await getIntakeService().start(body.customerId, body.workItemId, by, {
        purpose: body.purpose,
        ...(body.reason !== undefined && { reason: body.reason }),
        ...(body.assignments !== undefined && { assignments: body.assignments }),
        ...(body.stepParameters !== undefined && { stepParameters: body.stepParameters }),
      });
      res.status(201).json({ data: serialiseIntake(intake) });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);

// Approve as the harness needs it: each change request created with
// `autoMerge` and `targetBranch` as given, and, with `start: false`, left for
// the harness to start after its own pins.
devCrIntakeRouter.post(
  '/intakes/:id/approve',
  validate({ params: intakeParamsSchema, body: devIntakeApproveBodySchema }),
  async (req, res, next) => {
    try {
      const body = req.body as DevIntakeApproveBody;
      const { id } = req.params as { id: string };
      const intake = await getIntakeStore().get(id);
      if (intake?.customerId !== body.customerId) {
        throw new IntakeRefusedError('INTAKE_NOT_FOUND', `intake ${id} not found`);
      }
      const by = actorId(actorOf(req));
      const created = await getIntakeService().approve(
        id,
        {
          version: body.version,
          ...(body.titles !== undefined && { titles: body.titles }),
          harness: {
            ...(body.autoMerge !== undefined && { autoMerge: body.autoMerge }),
            ...(body.targetBranch !== undefined && { targetBranch: body.targetBranch }),
            ...(body.start !== undefined && { start: body.start }),
          },
        },
        by,
      );
      res.json({ data: created });
    } catch (error) {
      next(toHttpError(error));
    }
  },
);
