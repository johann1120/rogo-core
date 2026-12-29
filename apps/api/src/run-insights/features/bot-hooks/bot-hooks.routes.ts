// A System's hooks (_plans/cr-retro/improvement-bot.md, 2.5), mounted at `/api/systems/:id/hooks`:
//
// - `GET /`: the System's hooks, each with its latest deliveries
// - `POST /`: hook a URL to some event types; the secret is returned this once
// - `PATCH /:hookId`: change the URL or the events, or switch it off (`active: false`)
// - `DELETE /:hookId`: remove it and its deliveries
// - `POST /:hookId/test`: a `ping`, posted at once; answers with what came of it
// - `POST /:hookId/redeliver`: re-send the customer's events since a time, as new deliveries
//
// A person's only: none declares `allowsSystems()`, so the default deny refuses a system here.

import {
  type BotHookCreateBody,
  type BotHookCreatedWire,
  type BotHookDeliveryWire,
  type BotHookRedeliverBody,
  type BotHookRedeliveredWire,
  type BotHookUpdateBody,
  type BotHookWire,
  botHookCreateBodySchema,
  botHookParamSchema,
  botHookRedeliverBodySchema,
  botHooksSystemParamSchema,
  botHookUpdateBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getBotHooks,
  type HookRefusal,
  HookRefusedError,
  type SubscriptionView,
} from '../../core/bot-hooks/BotHooks.js';
import { getBotHookDispatcher } from '../../core/bot-hooks/Dispatcher.js';
import type { Delivery } from '../../core/bot-hooks/domain.js';

export const botHooksRouter: ExpressRouter = Router({ mergeParams: true });

const STATUS: Record<HookRefusal, number> = {
  NOT_FOUND: 404,
  SYSTEM_INACTIVE: 409,
  BUILT_IN: 409,
  BAD_URL: 422,
};

async function orHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof HookRefusedError) {
      throw new HttpError(STATUS[error.code], error.code, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

function wireDelivery(delivery: Delivery): BotHookDeliveryWire {
  return {
    id: delivery.id,
    type: delivery.type,
    eventId: delivery.eventId,
    redelivery: delivery.redelivery,
    changeRequestId: delivery.body.changeRequestId,
    attempts: delivery.attempts,
    nextAt: iso(delivery.nextAt),
    deliveredAt: iso(delivery.deliveredAt),
    givenUpAt: iso(delivery.givenUpAt),
    lastAttemptAt: iso(delivery.lastAttemptAt),
    lastStatus: delivery.lastStatus,
    lastError: delivery.lastError,
    createdAt: delivery.createdAt.toISOString(),
  };
}

function wireHook(view: SubscriptionView): BotHookWire {
  return {
    id: view.id,
    systemId: view.systemId,
    customerId: view.customerId,
    url: view.url,
    events: view.events,
    active: view.active,
    createdBy: view.createdBy,
    createdAt: view.createdAt.toISOString(),
    recent: view.recent.map((delivery) => wireDelivery(delivery)),
  };
}

export async function hooksOf(systemId: string): Promise<BotHookWire[]> {
  const hooks = await getBotHooks().list(systemId);
  return hooks.map((hook) => wireHook(hook));
}

botHooksRouter.get('/', validate({ params: botHooksSystemParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  res.json({ data: await hooksOf(id) });
});

botHooksRouter.post(
  '/',
  validate({ params: botHooksSystemParamSchema, body: botHookCreateBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as BotHookCreateBody;
    const created = await orHttp(() => getBotHooks().create(id, body, actorId(actorOf(req))));
    const data: BotHookCreatedWire = {
      hook: wireHook(created.subscription),
      secret: created.secret,
    };
    res.status(201).json({ data });
  },
);

export async function changeHook(
  id: string,
  hookId: string,
  body: BotHookUpdateBody,
): Promise<BotHookWire> {
  const updated = await orHttp(() =>
    getBotHooks().update(id, hookId, {
      ...(body.url !== undefined && { url: body.url }),
      ...(body.events !== undefined && { events: body.events }),
      ...(body.active !== undefined && { active: body.active }),
    }),
  );
  return wireHook(updated);
}

botHooksRouter.patch(
  '/:hookId',
  validate({ params: botHookParamSchema, body: botHookUpdateBodySchema }),
  async (req, res) => {
    const { id, hookId } = req.params as { id: string; hookId: string };
    res.json({ data: await changeHook(id, hookId, req.body as BotHookUpdateBody) });
  },
);

export function removeHook(id: string, hookId: string): Promise<void> {
  return orHttp(() => getBotHooks().remove(id, hookId));
}

botHooksRouter.delete('/:hookId', validate({ params: botHookParamSchema }), async (req, res) => {
  const { id, hookId } = req.params as { id: string; hookId: string };
  await removeHook(id, hookId);
  res.status(204).send();
});

// Posted at once, not by the next pass: a person waits for the answer.
export async function testHook(id: string, hookId: string): Promise<BotHookDeliveryWire> {
  const ping = await orHttp(() => getBotHooks().ping(id, hookId));
  const outcome = await getBotHookDispatcher().attempt(ping);
  return wireDelivery({ ...ping, ...outcome });
}

botHooksRouter.post('/:hookId/test', validate({ params: botHookParamSchema }), async (req, res) => {
  const { id, hookId } = req.params as { id: string; hookId: string };
  res.json({ data: await testHook(id, hookId) });
});

export function redeliverHook(
  id: string,
  hookId: string,
  body: BotHookRedeliverBody,
): Promise<BotHookRedeliveredWire> {
  return orHttp(() =>
    getBotHooks().redeliver(id, hookId, {
      since: new Date(body.since),
      ...(body.eventTypes !== undefined && { eventTypes: body.eventTypes }),
      ...(body.changeRequestId !== undefined && { changeRequestId: body.changeRequestId }),
    }),
  );
}

botHooksRouter.post(
  '/:hookId/redeliver',
  validate({ params: botHookParamSchema, body: botHookRedeliverBodySchema }),
  async (req, res) => {
    const { id, hookId } = req.params as { id: string; hookId: string };
    const data = await redeliverHook(id, hookId, req.body as BotHookRedeliverBody);
    res.status(202).json({ data });
  },
);
