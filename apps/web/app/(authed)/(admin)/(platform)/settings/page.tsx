// Settings — server component (_plans/settings-registry/settings-registry.md, 4.2). Reads every
// declared setting at one scope — global, the customer picked in the header, or one of that
// customer's repositories, named by the query string (`?level=customer`,
// `?level=repository&id=<repository>`) — with the override stored there, the value in force and
// where it came from; and the overrides nothing resolves (2.7). The client view saves and resets,
// then reads the page again.
//
// The repositories offered are the header customer's (`/api/work-items/choices`). A repository
// the URL names that is not the customer's is not shown: the page says so and shows global. A
// failed read of the unresolved overrides leaves that notice out, not the page.

import type {
  ChoicesResponse,
  SettingScopeWire,
  SettingsListResponse,
  SettingsUnresolvedResponse,
  SettingUnresolvedWire,
} from '@rogo/api-schemas';
import { unstable_rethrow } from 'next/navigation';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { AdminPage } from '@/shared/components/admin/AdminPage';
import { LoadError } from '@/shared/components/ui/load-error';
import { serverFetch } from '@/shared/lib/serverFetch';

import { SettingsView } from './SettingsView';
import { PURPOSE, type ScopeChoice } from './settingsModel';

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const GLOBAL: ScopeChoice = { scope: { level: 'global', id: null }, name: 'Global' };

// The header customer's repositories, by name.
async function repositoriesOf(customerId: string): Promise<ScopeChoice[]> {
  const choices = await serverFetch<{ data: ChoicesResponse }>(
    `/api/work-items/choices?customerId=${encodeURIComponent(customerId)}`,
  );
  const seen = new Map<string, string>();
  for (const product of choices.data.products)
    for (const project of product.projects)
      for (const repository of project.repositories) seen.set(repository.id, repository.name);
  return [...seen]
    .map(([id, name]): ScopeChoice => ({ scope: { level: 'repository', id }, name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

// The scope the URL names, when the header customer offers it; else global, and why.
function pickScope(
  level: string | undefined,
  repositoryId: string | undefined,
  customer: ScopeChoice | null,
  repositories: readonly ScopeChoice[],
): { readonly picked: ScopeChoice; readonly notOffered: string | null } {
  if (level === 'customer') {
    return customer === null
      ? { picked: GLOBAL, notOffered: 'There is no customer to show settings for.' }
      : { picked: customer, notOffered: null };
  }
  if (level === 'repository') {
    const repository = repositories.find(
      (r) => repositoryId !== undefined && r.scope.id === repositoryId,
    );
    return repository === undefined
      ? { picked: GLOBAL, notOffered: 'That repository is not one of the customer in the header.' }
      : { picked: repository, notOffered: null };
  }
  return { picked: GLOBAL, notOffered: null };
}

async function unresolvedOverrides(): Promise<SettingUnresolvedWire[]> {
  try {
    const response = await serverFetch<SettingsUnresolvedResponse>('/api/settings/unresolved');
    return response.data;
  } catch (error) {
    unstable_rethrow(error);
    return [];
  }
}

export default async function SettingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const search = await searchParams;
  const level = one(search['level']);
  const repositoryId = one(search['id']);

  const state = await getTenantState();
  const customerId = state.tenant?.customerId ?? null;
  const customerName =
    state.clients.flatMap((client) => client.customers).find((c) => c.id === customerId)?.name ??
    'This customer';
  const customer: ScopeChoice | null =
    customerId === null
      ? null
      : { scope: { level: 'customer', id: customerId }, name: customerName };

  let repositories: ScopeChoice[] = [];
  if (customerId !== null) {
    try {
      repositories = await repositoriesOf(customerId);
    } catch (error) {
      unstable_rethrow(error);
      return (
        <AdminPage title="Settings" purpose={PURPOSE}>
          <LoadError what="the customer's repositories" error={error} />
        </AdminPage>
      );
    }
  }

  const { picked, notOffered } = pickScope(level, repositoryId, customer, repositories);
  const scope: SettingScopeWire = picked.scope;

  let settings: SettingsListResponse;
  try {
    const query = new URLSearchParams({ level: scope.level });
    if (scope.id !== null) query.set('id', scope.id);
    settings = await serverFetch<SettingsListResponse>(`/api/settings?${query.toString()}`);
  } catch (error) {
    unstable_rethrow(error);
    return (
      <AdminPage title="Settings" purpose={PURPOSE}>
        <LoadError what="the settings" error={error} />
      </AdminPage>
    );
  }
  const unresolved = await unresolvedOverrides();

  return (
    <div className="flex flex-col gap-4">
      {state.error === null ? null : <LoadError what="the customers" error={state.error} />}
      <SettingsView
        key={`${scope.level}-${scope.id ?? 'global'}`}
        scope={scope}
        scopes={[GLOBAL, ...(customer === null ? [] : [customer]), ...repositories]}
        notOffered={notOffered}
        settings={settings.data}
        unresolved={unresolved}
      />
    </div>
  );
}
