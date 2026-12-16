// Subscriptions — server component (_plans/subscription-fallback/design.md, D11). Reads every
// subscription of this environment with its cooldown, its last usage read and the slots held on
// it; the client view changes a subscription's settings, clears its cooldown and reads its usage
// now, then reads the page again. Beside them, this month on the plans
// (tokens-and-cost-everywhere 6.5): a failed read of it is shown as such, never as an empty month,
// and never keeps the settings from loading.

import type { PlanFigures, Subscription } from '@rogo/api-schemas';

import { serverFetch } from '@/shared/lib/serverFetch';

import { SubscriptionsView } from './SubscriptionsView';

export default async function SubscriptionsPage() {
  const [subscriptions, month] = await Promise.all([
    serverFetch<{ data: Subscription[] }>('/api/subscriptions'),
    serverFetch<{ data: PlanFigures }>('/api/subscriptions/figures').then(
      (figures) => ({ figures: figures.data }),
      (error: unknown) => ({ error }),
    ),
  ]);
  return <SubscriptionsView subscriptions={subscriptions.data} month={month} />;
}
