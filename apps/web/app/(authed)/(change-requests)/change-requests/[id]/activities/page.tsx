import { LoadError } from '@/shared/components/ui/load-error';
import { pageRead } from '@/shared/lib/pageRead';

import { ExecutionSpine } from '../../../../(admin)/(change-requests)/activities/ExecutionSpine';
import { fetchCrExecutionData } from './data';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

// The same spine as `/activities`, scope fixed to this CR — steered from the
// request's own page, where the scope is already known (Design plan notes).
// Ran CR-level steps are locked; per-phase steps stay editable regardless of
// how many phases already ran.
export default async function ChangeRequestActivitiesPage({ params }: PageProps) {
  const { id } = await params;

  const read = await pageRead(fetchCrExecutionData(id));
  if (!read.ok) return <LoadError className="m-6" what="the activities" error={read.error} />;
  const data = read.data;

  return (
    <div className="px-8 py-6">
      <div className="mb-4">
        <h1 className="text-2xl font-semibold">Activities</h1>
        <p className="text-sm text-muted-foreground">
          Who works each activity of this request, and on what.{' '}
          <a href={`/change-requests/${id}`} className="text-info hover:underline">
            ← back to CR
          </a>
        </p>
      </div>
      <ExecutionSpine
        rows={data.rows}
        activities={data.activities}
        agents={data.agents}
        scope="change_request"
        scopeId={id}
        lockedRuns={data.lockedRuns}
      />
    </div>
  );
}
