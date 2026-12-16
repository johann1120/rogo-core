import { redirect } from 'next/navigation';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

// Replaced by the Activities tab (admin-ui-execution-and-defaults Phase 5) —
// same spine, scope fixed to this CR. This was the last consumer of
// `AssignmentTable`/`AssignmentForm`/`assignments/data.ts`; deleted alongside
// this redirect (Phase 2 deferred their removal to here, see its note).
export default async function ChangeRequestAgentsPage({ params }: PageProps): Promise<never> {
  const { id } = await params;
  redirect(`/change-requests/${id}/activities`);
}
