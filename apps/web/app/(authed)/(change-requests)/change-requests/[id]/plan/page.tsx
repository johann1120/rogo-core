// The full-page plan-progress variant — server-fetches the snapshot once,
// same shape as `[id]/page.tsx`, and hands it to the client view.

import { PlanPageView } from '@/change-requests/components/PlanPageView';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { env } from '@/env';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { LoadError } from '@/shared/components/ui/load-error';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

export default async function ChangeRequestPlanPage({ params }: PageProps) {
  const { id } = await params;

  const read = await pageRead(
    serverFetch<{ data: CrSnapshot }>(`/api/change-requests/${id}/snapshot`),
  );
  if (!read.ok) return <LoadError className="m-6" what="this plan" error={read.error} />;
  const snapshot = read.data.data;

  const accessToken = await pageAccessToken();

  const browserApiUrl = env.apiUrl;

  return <PlanPageView snapshot={snapshot} apiUrl={browserApiUrl} accessToken={accessToken} />;
}
