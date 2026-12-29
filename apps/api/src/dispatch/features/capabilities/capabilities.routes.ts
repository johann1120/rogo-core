// Capabilities (_plans/initiatives-and-epics/detailed-design-stage4.md, 10), mounted at
// `/api/capabilities`: the customer's capabilities with their members named and the
// suggestions above them; add one, change one whole, delete one. Every route carries
// `customerId`; it is a filter, not access control, as on every route since stage 1.

import {
  type CapabilityBody,
  capabilitiesQuerySchema,
  capabilityBodySchema,
  idParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getCapabilityService } from '../../core/capabilities/CapabilityService.js';
import { CapabilityRefusedError } from '../../core/capabilities/errors.js';

export const capabilitiesRouter: ExpressRouter = Router();

export async function orCapabilityHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof CapabilityRefusedError) {
      throw new HttpError(
        error.refusal === 'NOT_FOUND' ? 404 : 409,
        error.refusal,
        error.message,
        error.detail,
        { retriable: false, cause: error },
      );
    }
    throw error;
  }
}

async function pageOf(customerId: string) {
  return { data: await getCapabilityService().page(customerId) };
}

capabilitiesRouter.get('/', validate({ query: capabilitiesQuerySchema }), async (req, res) => {
  const { customerId } = req.query as unknown as { customerId: string };
  res.json(await pageOf(customerId));
});

capabilitiesRouter.post('/', validate({ body: capabilityBodySchema }), async (req, res) => {
  const body = req.body as CapabilityBody;
  await orCapabilityHttp(() => getCapabilityService().create(body, actorId(actorOf(req))));
  res.status(201).json(await pageOf(body.customerId));
});

capabilitiesRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: capabilityBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as CapabilityBody;
    await orCapabilityHttp(() => getCapabilityService().update(id, body));
    res.json(await pageOf(body.customerId));
  },
);

capabilitiesRouter.delete(
  '/:id',
  validate({ params: idParamSchema, query: capabilitiesQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    await orCapabilityHttp(() => getCapabilityService().delete(customerId, id));
    res.status(204).send();
  },
);
