// The Systems page's routes (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The
// page"), mounted at `/api/systems`:
//
// - `GET /`: every system, Rogo's own first
// - `POST /`: add one, by its name, its Auth0 client id and its customer
// - `PATCH /:id`: edit one, or deactivate it (`active: false`); an operations System's
//   "Proposals go to" (`proposesForCustomerId`) is set here
//
// A person's only: none declares `allowsSystems()`, so the default deny refuses a system here.

import {
  idParamSchema,
  type System,
  type SystemCreateBody,
  type SystemUpdateBody,
  systemCreateBodySchema,
  systemUpdateBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  BuiltInSystemError,
  ClientIdTakenError,
  ProposalsCustomerError,
  SystemNotFoundError,
  UnknownCustomerError,
} from '../../core/identity/errors.js';
import type { StoredSystem } from '../../core/identity/ports/SystemStore.port.js';
import { addSystem, changeSystem, listSystems } from '../../core/identity/systems.js';

export const systemsRouter: ExpressRouter = Router();

function wire(system: StoredSystem): System {
  return { ...system, createdAt: system.createdAt.toISOString() };
}

function httpErrorOf(error: unknown): unknown {
  if (error instanceof SystemNotFoundError) {
    return new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
  }
  if (error instanceof ClientIdTakenError) {
    return new HttpError(409, 'CLIENT_ID_TAKEN', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof BuiltInSystemError) {
    return new HttpError(409, 'BUILT_IN', error.message, undefined, {
      retriable: false,
      cause: error,
    });
  }
  if (error instanceof UnknownCustomerError) {
    return new HttpError(
      422,
      'VALIDATION_FAILED',
      error.message,
      {
        problems: [{ field: 'customerId', message: 'Pick a customer.' }],
      },
      { cause: error },
    );
  }
  if (error instanceof ProposalsCustomerError) {
    return new HttpError(
      422,
      'VALIDATION_FAILED',
      error.message,
      {
        problems: [
          {
            field: 'proposesForCustomerId',
            message: 'Only an operations System names where its proposals go.',
          },
        ],
      },
      { cause: error },
    );
  }
  return error;
}

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw httpErrorOf(error);
  }
}

export async function systemsAll(): Promise<System[]> {
  const systems = await listSystems();
  return systems.map((system) => wire(system));
}

export async function registerSystem(body: SystemCreateBody, by: RecordedActor): Promise<System> {
  return wire(await orHttp(() => addSystem(body, by)));
}

systemsRouter.get('/', async (_req, res) => {
  res.json({ data: await systemsAll() });
});

systemsRouter.post('/', validate({ body: systemCreateBodySchema }), async (req, res) => {
  const data = await registerSystem(req.body as SystemCreateBody, actorOf(req));
  res.status(201).json({ data });
});

export async function editSystem(id: string, body: SystemUpdateBody): Promise<System> {
  const system = await orHttp(() =>
    changeSystem(id, {
      ...(body.name !== undefined && { name: body.name }),
      ...(body.auth0ClientId !== undefined && { auth0ClientId: body.auth0ClientId }),
      ...(body.customerId !== undefined && { customerId: body.customerId }),
      ...(body.proposesForCustomerId !== undefined && {
        proposesForCustomerId: body.proposesForCustomerId,
      }),
      ...(body.active !== undefined && { active: body.active }),
    }),
  );
  return wire(system);
}

systemsRouter.patch(
  '/:id',
  validate({ params: idParamSchema, body: systemUpdateBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    res.json({ data: await editSystem(id, req.body as SystemUpdateBody) });
  },
);
