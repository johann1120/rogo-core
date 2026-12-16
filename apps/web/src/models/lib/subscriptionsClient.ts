// Subscriptions, from the browser (_plans/subscription-fallback/design.md, D1, D7, D8, D11):
// `/api/subscriptions`. The Subscriptions page reads the list on the server; from here it
// changes a subscription's settings, clears its cooldown and asks it for its usage now. Each
// answers the subscription as it then stands. Nothing is created or deleted here: the seed
// makes one row per subscription harness in each environment.

import type { HarnessId, Subscription, UpdateSubscriptionBody } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

function pathOf(harness: HarnessId): string {
  return `/api/subscriptions/${encodeURIComponent(harness)}`;
}

/** What is sent changes, the rest stays: send only what the operator changed. */
export async function changeSubscription(
  api: BrowserApi,
  harness: HarnessId,
  body: UpdateSubscriptionBody,
): Promise<Subscription> {
  const envelope = await browserFetch<Envelope<Subscription>>(api, pathOf(harness), {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  return envelope.data;
}

/** Ends a cooldown before its time. Refused (409) for a missing login the box still lacks. */
export async function clearCooldown(api: BrowserApi, harness: HarnessId): Promise<Subscription> {
  const envelope = await browserFetch<Envelope<Subscription>>(
    api,
    `${pathOf(harness)}/clear-cooldown`,
    { method: 'POST' },
  );
  return envelope.data;
}

/**
 * Reads the plan's usage now. Refused (409) when the harness cannot be asked or every slot is
 * held; 502 when the vendor did not answer.
 */
export async function refreshUsage(api: BrowserApi, harness: HarnessId): Promise<Subscription> {
  const envelope = await browserFetch<Envelope<Subscription>>(
    api,
    `${pathOf(harness)}/refresh-usage`,
    { method: 'POST' },
  );
  return envelope.data;
}
