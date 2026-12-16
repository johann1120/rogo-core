// Systems — server component (_plans/initiatives-and-epics/detailed-design-stage4.md, 11 "The
// page"). Reads every system, the clients and customers to name and pick from, the customer in
// the header, and how many work items each system filed; the client view adds, edits and
// deactivates, then reads the page again.
//
// A system's count is its customer's list's Created by count: one read per customer that has a
// system, filtered to that customer's systems so it carries few rows. A read that fails leaves
// that customer's counts unknown rather than failing the page.

import type { BotHookWire, System, WorkItemListResponse } from '@rogo/api-schemas';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';

import { SystemsView } from './SystemsView';

async function filedCounts(systems: readonly System[]): Promise<Record<string, number>> {
  const byCustomer = new Map<string, string[]>();
  for (const system of systems) {
    if (system.builtIn || system.customerId === null) continue;
    byCustomer.set(system.customerId, [...(byCustomer.get(system.customerId) ?? []), system.id]);
  }
  const counted = await Promise.all(
    [...byCustomer].map(async ([customerId, ids]): Promise<[string, number][]> => {
      const params = new URLSearchParams({ customerId, createdBy: ids.join(',') });
      try {
        const list = await serverFetch<WorkItemListResponse>(
          `/api/work-items?${params.toString()}`,
        );
        // eslint-disable-next-line security/detect-object-injection -- a map of counts keyed by id, read only
        return ids.map((id) => [id, list.counts.createdBy[id] ?? 0]);
      } catch {
        return [];
      }
    }),
  );
  return Object.fromEntries(counted.flat());
}

// Each registered system's hooks (_plans/cr-retro/improvement-bot.md, 2.5), the operations
// System's among them (_plans/change-request-agent-interface.md, 5.6); a read that fails leaves
// that system's hooks unknown rather than failing the page.
async function hooksOf(
  systems: readonly System[],
): Promise<Record<string, readonly BotHookWire[] | null>> {
  const read = await Promise.all(
    systems
      .filter((system) => !system.builtIn)
      .map(async (system): Promise<[string, readonly BotHookWire[] | null]> => {
        try {
          const hooks = await serverFetch<{ data: BotHookWire[] }>(
            `/api/systems/${encodeURIComponent(system.id)}/hooks`,
          );
          return [system.id, hooks.data];
        } catch {
          return [system.id, null];
        }
      }),
  );
  return Object.fromEntries(read);
}

export default async function SystemsPage() {
  const [systems, tenant] = await Promise.all([
    serverFetch<{ data: System[] }>('/api/systems'),
    getTenantState(),
  ]);
  const [filed, hooks] = await Promise.all([filedCounts(systems.data), hooksOf(systems.data)]);
  const view = (
    <SystemsView
      systems={systems.data}
      clients={tenant.clients}
      filed={filed}
      customerId={tenant.tenant?.customerId ?? null}
      hooks={hooks}
    />
  );
  // The systems still list; the customers they belong to could not be read,
  // and the page says so instead of offering none (failures-always-visible 3.3).
  if (tenant.error === null) return view;
  return (
    <div className="flex flex-col gap-6">
      <LoadError what="the customers" error={tenant.error} />
      {view}
    </div>
  );
}
