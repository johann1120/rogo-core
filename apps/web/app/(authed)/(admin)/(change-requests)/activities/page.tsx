import type { ScopeLevel } from '@rogo/api-schemas';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { AdminPage } from '@/shared/components/admin/AdminPage';
import { ScopeSwitcher } from '@/shared/components/admin/ScopeSwitcher';
import { ApplyDefaults } from './ApplyDefaults';
import { fetchExecutionData, fetchFirstRepository } from './data';
import { ExecutionSpine } from './ExecutionSpine';
import { buildRows, unassignedCount } from './rows';

interface PageProps {
  readonly searchParams: Promise<{ readonly scope?: string; readonly id?: string }>;
}

// The Activities page: pipeline order, one scope at a time, every value
// saying where it came from (Goal). Default scope is `repository` on the
// first repository (today's `/assignments` default), `global` when there
// are none yet — resolved server-side, then REDIRECTED into the URL, so
// `?scope=&id=` is always the single source of truth: `ScopeSwitcher` reads
// it client-side independently, and a silent client/server default mismatch
// (it defaulting to 'global' while the server fetched 'repository') would
// show the wrong scope as pressed while rendering another scope's data.
export default async function ActivitiesPage({ searchParams }: PageProps) {
  const params = await searchParams;
  if (params.scope === undefined) {
    const { scope, scopeId } = await resolveScope();
    const query = new URLSearchParams({ scope, ...(scopeId !== null && { id: scopeId }) });
    redirect(`/activities?${query.toString()}`);
  }
  const scope = params.scope as ScopeLevel;
  const scopeId = params.id ?? null;

  const data = await fetchExecutionData(scope, scopeId);
  // The page's main action, only while it would change something: some
  // activity has no global assignment.
  const unassigned =
    scope === 'global' && data.rows !== null
      ? unassignedCount(buildRows(data.rows, data.activities, data.agents, scope))
      : 0;

  return (
    <AdminPage
      title="Activities"
      purpose="Who works each activity of the pipeline, and on what."
      action={unassigned > 0 ? <ApplyDefaults /> : undefined}
    >
      <div className="mb-6">
        <Suspense fallback={null}>
          <ScopeSwitcher
            entities={data.entities}
            disabledLevels={['change_request']}
            disabledHint="open a request to steer it"
          />
        </Suspense>
      </div>
      {data.rows === null ? (
        <p className="text-sm text-muted-foreground">
          {scope} {scopeId ?? ''} was not found — pick another scope above.
        </p>
      ) : (
        <ExecutionSpine
          rows={data.rows}
          activities={data.activities}
          agents={data.agents}
          scope={scope}
          scopeId={scopeId}
        />
      )}
    </AdminPage>
  );
}

// The default when the URL names no scope at all: repository on the first
// repository (today's `/assignments` default), global when there are none.
async function resolveScope(): Promise<{ scope: ScopeLevel; scopeId: string | null }> {
  const repo = await fetchFirstRepository();
  return repo ? { scope: 'repository', scopeId: repo.id } : { scope: 'global', scopeId: null };
}
