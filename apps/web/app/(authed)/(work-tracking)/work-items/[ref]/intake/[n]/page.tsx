// `/work-items/RQ-22/intake/1` — one change request intake
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4f). Reads the
// tenant, the work item by its number and its intakes, to find the one numbered
// here, and docks intake's one view on it by the intake's id — its conversation's
// (_plans/conversation-windows-and-detail-level.md, 3.4). The view reads the rest
// itself, as it does in its own window, and keeps the intake current from there.

import type { IntakeView as IntakeRow, WorkItem } from '@rogo/api-schemas';
import { notFound } from 'next/navigation';
import { IntakeView } from '@/change-requests/features/cr-intake/IntakeView';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { EmptyState } from '@/shared/components/ui/empty-state';
import { FittedPage } from '@/shared/components/ui/fitted-page';
import { LoadError } from '@/shared/components/ui/load-error';
import { ApiError } from '@/shared/lib/apiClient';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly ref: string; readonly n: string }>;
}

async function orNotFound<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
}

export default async function IntakeRoute({ params }: PageProps) {
  const { ref, n } = await params;
  const { tenant, error } = await getTenantState();
  if (error !== null) return <LoadError what="the customers" error={error} />;
  if (tenant === null) {
    return (
      <EmptyState
        title="No customer"
        description="Intake runs on a customer’s work item. Add a client and a customer under Org first."
      />
    );
  }
  const customer = encodeURIComponent(tenant.customerId);
  const { data: workItem } = await orNotFound(
    serverFetch<{ data: WorkItem }>(
      `/api/work-items/by-number/${encodeURIComponent(decodeURIComponent(ref))}?customerId=${customer}`,
    ),
  );
  const { data: intakes } = await serverFetch<{ data: IntakeRow[] }>(
    `/api/cr-intake/intakes?customerId=${customer}&workItemId=${encodeURIComponent(workItem.id)}`,
  );
  const intake = intakes.find((row) => String(row.number) === n);
  if (intake === undefined) notFound();

  return (
    <FittedPage>
      <IntakeView conversationId={intake.id} placement="dock" />
    </FittedPage>
  );
}
