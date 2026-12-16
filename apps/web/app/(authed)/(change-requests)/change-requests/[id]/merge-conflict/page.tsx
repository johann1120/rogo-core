// The merge conflict tool (_plans/merge-conflict-with-main.md 4.4) — server-fetches the CR snapshot
// and its open merge conflict once, the same shape as `[id]/page.tsx`, and hands both to the client
// view, which keeps them live. No open merge conflict is not an error: the tool says so and leads
// back to the change request.

import type { BaseConflictView } from '@rogo/api-schemas';

import { MergeConflictTool } from '@/change-requests/components/cr-detail/base-conflict/MergeConflictTool';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { env } from '@/env';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { LoadError } from '@/shared/components/ui/load-error';
import { ApiError } from '@/shared/lib/apiClient';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

// The open merge conflict; null when there is none (the api's 404 for it).
function mergeConflictOf(id: string): Promise<BaseConflictView | null> {
  return serverFetch<{ data: BaseConflictView }>(`/api/change-requests/${id}/base-conflict`).then(
    (res) => res.data,
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    },
  );
}

export default async function MergeConflictPage({ params }: PageProps) {
  const { id } = await params;

  const read = await pageRead(
    serverFetch<{ data: CrSnapshot }>(`/api/change-requests/${id}/snapshot`),
  );
  if (!read.ok) return <LoadError className="m-6" what="this change request" error={read.error} />;
  const conflict = await pageRead(mergeConflictOf(id));
  if (!conflict.ok) {
    return <LoadError className="m-6" what="this merge conflict" error={conflict.error} />;
  }

  const accessToken = await pageAccessToken();
  const browserApiUrl = env.apiUrl;

  return (
    <MergeConflictTool
      snapshot={read.data.data}
      initial={conflict.data}
      apiUrl={browserApiUrl}
      accessToken={accessToken}
    />
  );
}
