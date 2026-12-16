'use client';

// The full-page plan-progress variant (`/change-requests/[id]/plan`) — the
// same `<PlanChecklist>` the CR page pins to the top of the pipeline view
// (and to the rail's left column), given the whole page instead of a sticky
// strip or a narrow rail. Checklist rows are text, not buttons — this page's
// job is "where are we", not a second copy of the step inspector; "Open the
// pipeline", top right in the page header, is the one way to a step.
//
// Live, on the same wiring as the CR page: `useLiveCrSnapshot` folds `cr.*`
// events into the server snapshot, so a step completing ticks a row here
// without a reload. The live dot mirrors the one on the CR page's header —
// this page has its own header, so it needs its own.

import Link from 'next/link';
import { useEffect } from 'react';
import { changeRequestHref } from '@/change-requests/components/ChangeRequestRef';
import { CrProvider } from '@/change-requests/components/CrContext';
import { PlanChecklist } from '@/change-requests/features/plan-progress/PlanChecklist';
import { useLiveCrSnapshot } from '@/change-requests/hooks/useLiveCrSnapshot';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { Button } from '@/shared/components/ui/button';
import { ArrowLeftIcon } from '@/shared/components/ui/icons';
import { PageHeader } from '@/shared/components/ui/page-header';

export function PlanPageView({
  snapshot,
  apiUrl,
  accessToken,
}: {
  readonly snapshot: CrSnapshot;
  readonly apiUrl: string;
  readonly accessToken: string;
}) {
  const { state, connected, lastFoldedAt } = useLiveCrSnapshot(snapshot, apiUrl, accessToken);
  const cr = state.changeRequest;

  // The same curated `__ROGO_DEBUG` projection the CR page stamps, so the
  // checklist's latency gate (`lastFoldedAt.foldedAt − occurredAt`) can be
  // read on this page too. Ids and stamps only.
  useEffect(() => {
    (globalThis as unknown as { __ROGO_DEBUG?: unknown }).__ROGO_DEBUG = {
      crId: cr.id,
      status: cr.status,
      openTicketIds: state.openTickets.map((t) => t.id),
      openTicketsLen: state.openTickets.length,
      lastFoldedAt,
    };
  }, [cr.id, cr.status, state.openTickets, lastFoldedAt]);

  return (
    <CrProvider crId={cr.id} apiUrl={apiUrl} accessToken={accessToken}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={
            <Link
              href={changeRequestHref(cr.id)}
              className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeftIcon className="size-3.5" />
              CR-{cr.crNumber}
            </Link>
          }
          title={cr.title}
          meta={
            <span
              className={connected ? 'text-xs text-success' : 'text-xs text-warning'}
              data-testid="plan-page-live"
            >
              {connected ? '● live' : '○ reconnecting…'}
            </span>
          }
          description={cr.slug}
          actions={
            <Button asChild size="sm">
              <Link href={`/change-requests/${cr.id}?view=pipeline`}>Open the pipeline</Link>
            </Button>
          }
        />
        <PlanChecklist snapshot={state} layout="page" />
      </div>
    </CrProvider>
  );
}
