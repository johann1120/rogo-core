'use client';

// Who paused a paused change request (_plans/dispatcher-keeps-work-moving.md 5.3, 4.5): "Paused by
// the Dispatcher: <reason>." with what clears it — the words `explain_cr` says — or "Paused by a
// person." Read from `GET /api/change-requests/:id/pause` while the page shows it paused (never at
// its stop point, which is no one's pause), and again when it moves. Says nothing until it is read.

import type { CrPause } from '@rogo/api-schemas';
import { useEffect, useState } from 'react';
import { fetchCrPause } from '@/change-requests/lib/unblockClient';
import { Banner } from '@/shared/components/ui/banner';
import type { BrowserApi } from '@/shared/lib/browserApi';

export function PausedByNote({
  api,
  crId,
  paused,
  moved,
}: {
  readonly api: BrowserApi;
  readonly crId: string;
  // Paused, and not waiting at its stop point.
  readonly paused: boolean;
  readonly moved: string;
}) {
  const [pause, setPause] = useState<CrPause | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` is the trigger — the change request moved, so read again
  useEffect(() => {
    if (!paused) return;
    const gone = new AbortController();
    fetchCrPause(api, crId).then(
      (read) => {
        if (!gone.signal.aborted) setPause(read);
      },
      () => {
        // Best-effort: without a read the bar says nothing more.
      },
    );
    return () => {
      gone.abort();
    };
  }, [api, crId, paused, moved]);

  if (!paused) return null;
  if (pause?.by === 'person') {
    return (
      <Banner tone="info" className="basis-full" data-testid="paused-by">
        {pause.says}
      </Banner>
    );
  }
  if (pause?.by !== 'dispatcher') return null;
  return (
    <Banner tone="info" className="basis-full" data-testid="paused-by">
      <span data-testid="paused-by-says">{pause.says}</span>{' '}
      <span className="text-muted-foreground">{pause.clears}.</span>
    </Banner>
  );
}
