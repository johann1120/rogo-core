// The one way the CR monitor and Delivery talk across windows (_plans/delivery-list-and-cr-monitor.md,
// 4.1): a `BroadcastChannel` per customer, carrying hints only — "select this change request". A
// lost hint costs a click, never state. It owns "Open in Delivery" too: the Delivery window reached by its name, told
// over the channel, or opened on the change request (`/delivery?cr=<id>`).

import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';

export interface SelectHint {
  readonly type: 'select';
  readonly changeRequestId: string;
}

export const DELIVERY_WINDOW = 'rogo-delivery';

export function deliveryChannelName(customerId: string): string {
  return `rogo.delivery.${customerId}`;
}

/** The customer's channel; null where the browser has none (older Safari). */
export function openDeliveryChannel(customerId: string): BroadcastChannel | null {
  try {
    return new BroadcastChannel(deliveryChannelName(customerId));
  } catch {
    return null;
  }
}

function isSelect(data: unknown): data is SelectHint {
  if (typeof data !== 'object' || data === null) return false;
  const hint = data as Partial<SelectHint>;
  return hint.type === 'select' && typeof hint.changeRequestId === 'string';
}

/** Hears every `select` on the channel; anything else on it is ignored. Returns the unsubscribe. */
export function onSelectHint(
  channel: BroadcastChannel,
  handler: (changeRequestId: string) => void,
): () => void {
  const listener = (event: MessageEvent<unknown>): void => {
    if (isSelect(event.data)) handler(event.data.changeRequestId);
  };
  channel.addEventListener('message', listener);
  return () => {
    channel.removeEventListener('message', listener);
  };
}

export function postSelect(channel: BroadcastChannel | null, changeRequestId: string): void {
  channel?.postMessage({ type: 'select', changeRequestId } satisfies SelectHint);
}

/** Delivery names its window this on mount, so "Open in Delivery" can reach it by name. */
export function nameDeliveryWindow(): void {
  window.name = DELIVERY_WINDOW;
}

function showsDelivery(target: Window): boolean {
  try {
    return target.location.pathname === '/delivery';
  } catch {
    return false;
  }
}

/**
 * "Open in Delivery": the Delivery window, reached by its name — `window.open` on a named window
 * brings it to the front, which `opener.focus()` from a popup does not. Already on Delivery, it is
 * told to select the change request over the channel (no reload); otherwise, or with no channel, it
 * is opened (or reused) on `/delivery?cr=<id>`. MUST be called straight from a click.
 */
export function openInDelivery(changeRequestId: string, customerId: string): void {
  const target = globalThis.open('', DELIVERY_WINDOW);
  if (target === null) return;
  const channel = showsDelivery(target) ? openDeliveryChannel(customerId) : null;
  if (channel === null) {
    target.location.href = changeRequestHref(changeRequestId);
  } else {
    postSelect(channel, changeRequestId);
    channel.close();
  }
  target.focus();
}
