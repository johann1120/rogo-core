import type {
  Activity,
  Agent,
  Client,
  Customer,
  EffectiveAssignmentRow,
  ExecutionProfileDto,
  Repository,
  ScopeLevel,
} from '@rogo/api-schemas';

import type { ScopeEntityOption } from '@/shared/components/admin/ScopeSwitcher';
import { ApiError } from '@/shared/lib/apiClient';
import { serverFetch } from '@/shared/lib/serverFetch';

interface ListEnvelope<T> {
  data: T[];
  nextCursor: string | null;
}
interface DataEnvelope<T> {
  data: T;
}

// Everything the Activities page needs for one scope, in one bundle — the
// page owns layout, this module owns the fetch + the entity-option mapping
// (same split as the old `assignments/data.ts`).
export interface ExecutionData {
  // null when the scope names an entity that doesn't exist (a stale `?id=`,
  // a deleted repository) — the page renders "not found", not a crash.
  rows: EffectiveAssignmentRow[] | null;
  activities: Activity[];
  agents: Agent[];
  profiles: ExecutionProfileDto[];
  entities: Partial<Record<ScopeLevel, readonly ScopeEntityOption[]>>;
}

export async function fetchExecutionData(
  scopeLevel: ScopeLevel,
  scopeId: string | null,
): Promise<ExecutionData> {
  const [activitiesRes, agentsRes, profilesRes, clientsRes, customersRes, reposRes, rows] =
    await Promise.all([
      serverFetch<ListEnvelope<Activity>>('/api/activities?limit=100'),
      serverFetch<ListEnvelope<Agent>>('/api/agents?limit=100'),
      serverFetch<DataEnvelope<ExecutionProfileDto[]>>('/api/agents/execution-profiles'),
      serverFetch<ListEnvelope<Client>>('/api/clients?limit=100'),
      serverFetch<ListEnvelope<Customer>>('/api/customers?limit=100'),
      serverFetch<ListEnvelope<Repository>>('/api/repositories?limit=100'),
      fetchEffectiveRows(scopeLevel, scopeId),
    ]);

  return {
    rows,
    activities: activitiesRes.data,
    agents: agentsRes.data,
    profiles: profilesRes.data,
    entities: {
      client: clientsRes.data.map((c) => ({ id: c.id, label: c.name })),
      customer: customersRes.data.map((c) => ({ id: c.id, label: c.name })),
      repository: reposRes.data.map((r) => ({ id: r.id, label: r.name })),
    },
  };
}

async function fetchEffectiveRows(
  scopeLevel: ScopeLevel,
  scopeId: string | null,
): Promise<EffectiveAssignmentRow[] | null> {
  const query = new URLSearchParams({ scopeLevel, ...(scopeId !== null && { scopeId }) });
  try {
    const res = await serverFetch<DataEnvelope<EffectiveAssignmentRow[]>>(
      `/api/activity-assignments/effective?${query.toString()}`,
    );
    return res.data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// The first repository, for the page's default scope when the URL names
// none (repository scope on it, same default `/assignments` used).
export async function fetchFirstRepository(): Promise<Repository | null> {
  const res = await serverFetch<ListEnvelope<Repository>>('/api/repositories?limit=1');
  return res.data[0] ?? null;
}
