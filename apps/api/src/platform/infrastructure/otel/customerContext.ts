// I3 (soft multi-tenant) — stamp the customer/tenant onto spans so Tempo's
// span-metrics + exemplars split per customer in Grafana, the day there's more
// than one. We carry the customer in OTel BAGGAGE (which flows down the context
// to every child span) and a SpanProcessor copies it onto each span as it
// starts — so even spans we don't create directly (the Temporal interceptor's,
// Prisma's, ioredis') get tagged, without threading customerId through every
// call site.

import { type Context, context, propagation, type Span } from '@opentelemetry/api';
import type { SpanProcessor } from '@opentelemetry/sdk-trace-base';

const CUSTOMER_KEY = 'customer.id';
const CLIENT_KEY = 'tenant.client.id';

/** Run `fn` with the customer/tenant in baggage, so every span created within
 *  (agent, DB, Redis, …) is tagged with it by CustomerBaggageSpanProcessor. */
export function runWithCustomer<T>(customerId: string, clientId: string, fn: () => T): T {
  const baggage = propagation.createBaggage({
    [CUSTOMER_KEY]: { value: customerId },
    [CLIENT_KEY]: { value: clientId },
  });
  return context.with(propagation.setBaggage(context.active(), baggage), fn);
}

/** Copies the customer/tenant from the active baggage onto each span at start. */
export class CustomerBaggageSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context): void {
    const baggage = propagation.getBaggage(parentContext);
    if (!baggage) return;
    const customer = baggage.getEntry(CUSTOMER_KEY)?.value;
    if (customer !== undefined) span.setAttribute(CUSTOMER_KEY, customer);
    const client = baggage.getEntry(CLIENT_KEY)?.value;
    if (client !== undefined) span.setAttribute(CLIENT_KEY, client);
  }

  onEnd(): void {
    // no-op
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
}
