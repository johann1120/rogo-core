// A System's hooks, from the browser: `/api/systems/:id/hooks`
// (_plans/cr-retro/improvement-bot.md, 2.5). The Systems page reads them on the server; from here
// it adds one (its secret shown once), switches one off or on, removes one, tests one and asks
// for a redelivery.

import type {
  BotHookCreateBody,
  BotHookCreatedWire,
  BotHookDeliveryWire,
  BotHookRedeliverBody,
  BotHookRedeliveredWire,
  BotHookUpdateBody,
  BotHookWire,
} from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

const hooksOf = (systemId: string): string => `/api/systems/${encodeURIComponent(systemId)}/hooks`;
const hookOf = (systemId: string, hookId: string): string =>
  `${hooksOf(systemId)}/${encodeURIComponent(hookId)}`;

export async function addHook(
  api: BrowserApi,
  systemId: string,
  body: BotHookCreateBody,
): Promise<BotHookCreatedWire> {
  const envelope = await browserFetch<Envelope<BotHookCreatedWire>>(api, hooksOf(systemId), {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

export async function changeHook(
  api: BrowserApi,
  systemId: string,
  hookId: string,
  body: BotHookUpdateBody,
): Promise<BotHookWire> {
  const envelope = await browserFetch<Envelope<BotHookWire>>(api, hookOf(systemId, hookId), {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

export async function removeHook(api: BrowserApi, systemId: string, hookId: string): Promise<void> {
  await browserFetch<undefined>(api, hookOf(systemId, hookId), { method: 'DELETE' });
}

// A `ping`, posted at once: what came of it.
export async function testHook(
  api: BrowserApi,
  systemId: string,
  hookId: string,
): Promise<BotHookDeliveryWire> {
  const envelope = await browserFetch<Envelope<BotHookDeliveryWire>>(
    api,
    `${hookOf(systemId, hookId)}/test`,
    { method: 'POST' },
  );
  return envelope.data;
}

export async function redeliverHook(
  api: BrowserApi,
  systemId: string,
  hookId: string,
  body: BotHookRedeliverBody,
): Promise<BotHookRedeliveredWire> {
  const envelope = await browserFetch<Envelope<BotHookRedeliveredWire>>(
    api,
    `${hookOf(systemId, hookId)}/redeliver`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return envelope.data;
}
