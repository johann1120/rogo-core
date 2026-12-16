'use client';

// The full CR view in an existing workspace. Only the initial read differs from the
// server-rendered page; CrLiveView owns the same views, controls, tickets and live updates.
import type { LinkedWorkItem } from '@rogo/api-schemas';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CrLiveView } from '@/change-requests/components/cr-detail/CrLiveView';
import { ApiError, fetchCrSnapshot } from '@/change-requests/lib/crClient';
import { type CrExecutionData, readCrExecutionData } from '@/change-requests/lib/crExecutionRead';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { Button } from '@/shared/components/ui/button';
import { LoadError } from '@/shared/components/ui/load-error';
import { browserFetch, useBrowserApi } from '@/shared/lib/browserApi';

interface DetailRead {
  readonly id: string;
  readonly snapshot: CrSnapshot;
  readonly executionData: CrExecutionData | null;
  readonly workItem: LinkedWorkItem | null;
}

export function ChangeRequestDetail({ id }: { readonly id: string }) {
  const api = useBrowserApi(),
    router = useRouter();
  const [read, setRead] = useState<DetailRead | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [retry, setRetry] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly requests the same read again.
  useEffect(() => {
    let gone = false;
    async function load() {
      const snapshot = await fetchCrSnapshot(api.apiUrl, api.accessToken, id);
      const [executionData, workItem] = await Promise.all([
        readCrExecutionData(<T,>(path: string) => browserFetch<T>(api, path), id, snapshot).catch(
          () => null,
        ),
        browserFetch<{ data: LinkedWorkItem | null }>(
          api,
          `/api/work-items/by-change-request/${encodeURIComponent(id)}`,
        )
          .then((result) => result.data)
          .catch(() => null),
      ]);
      if (!gone) {
        setRead({ id, snapshot, executionData, workItem });
        setError(null);
      }
    }
    void load().catch((error_: unknown) => {
      if (gone) return;
      if (error_ instanceof ApiError && error_.status === 401) router.refresh();
      setError(error_);
    });
    return () => {
      gone = true;
    };
  }, [api, id, retry, router]);
  if (read?.id === id)
    return (
      <CrLiveView
        key={id}
        snapshot={read.snapshot}
        executionData={read.executionData}
        workItem={read.workItem}
        apiUrl={api.apiUrl}
        accessToken={api.accessToken}
      />
    );
  if (error !== null)
    return (
      <div className="flex flex-col gap-3">
        <LoadError what="this change request" error={error} />
        <Button
          variant="outline"
          onClick={() => {
            setError(null);
            setRetry(retry + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Reading the change request…
    </p>
  );
}
