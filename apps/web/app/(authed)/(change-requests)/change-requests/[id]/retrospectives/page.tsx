// A change request's retrospectives (_plans/cr-retro/run-retrospective-service.md, 7.2): the
// standard looks back at its run — what in the workflow can be improved, where the cost went —
// with their findings, decisions and follow-up questions. Each one runs through the Run Analysis
// Service and is kept with the change request.

import type { RunRetrospectivesPageWire } from '@rogo/api-schemas';
import Link from 'next/link';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { RetrospectivesView } from '@/run-insights/components/run-retrospectives/RetrospectivesView';
import { LoadError } from '@/shared/components/ui/load-error';
import { PageHeader } from '@/shared/components/ui/page-header';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

// Each activity record's step, so evidence opens the step's card (`?step=`).
function stepsOf(snapshot: CrSnapshot): [string, string][] {
  return [
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((phase) => phase.activityRecords),
  ].map((record) => [record.id, record.activityType]);
}

export default async function RetrospectivesPage({ params }: PageProps) {
  const { id } = await params;
  const read = await pageRead(
    Promise.all([
      serverFetch<{ data: RunRetrospectivesPageWire }>(
        `/api/change-requests/${id}/run-retrospectives`,
      ),
      serverFetch<{ data: CrSnapshot }>(`/api/change-requests/${id}/snapshot`),
    ]),
  );
  if (!read.ok) return <LoadError className="m-6" what="the retrospectives" error={read.error} />;
  const page = read.data[0].data;
  const snapshot = read.data[1].data;
  const cr = snapshot.changeRequest;

  return (
    <div className="mx-auto flex max-w-[72rem] flex-col gap-6 px-8 py-6">
      <PageHeader
        back={
          <Link href={`/change-requests/${id}`} className="text-sm text-info hover:underline">
            ← CR-{cr.crNumber}
          </Link>
        }
        title="Retrospectives"
        description={`Looking back on “${cr.title}”: what in the workflow can be improved, and where the cost went.`}
      />
      <RetrospectivesView crId={id} initial={page} steps={stepsOf(snapshot)} />
    </div>
  );
}
