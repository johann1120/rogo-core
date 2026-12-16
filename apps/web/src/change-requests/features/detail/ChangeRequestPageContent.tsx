// CR detail — server-fetches the snapshot once, hydrates <CrLiveView>
// for the live updates. The same endpoint is what the client falls back
// to on a hard refresh.

import type { LinkedWorkItem } from '@rogo/api-schemas';
import { CrLiveView } from '@/change-requests/components/cr-detail/CrLiveView';
import { DesignReviewSurface } from '@/change-requests/components/design-review/DesignReviewSurface';
import { findDesignReviewTicket } from '@/change-requests/components/design-review/designReviewTicket';
import { controlActOf, redoAskOf } from '@/change-requests/lib/controlAct';
import { fetchCrExecutionData } from '@/change-requests/lib/executionData';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { surfaceFor } from '@/change-requests/lib/surfaceFor';
import { env } from '@/env';
import { pageAccessToken } from '@/organization/lib/pageAccessToken';
import { LoadError } from '@/shared/components/ui/load-error';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

// The work item the CR belongs to, for "from RQ-22" (stage 2, chunk 4d): the
// work items feature's, read beside the snapshot. Best-effort: a CR page
// never fails over it.
async function workItemOf(id: string): Promise<LinkedWorkItem | null> {
  try {
    const res = await serverFetch<{ data: LinkedWorkItem | null }>(
      `/api/work-items/by-change-request/${encodeURIComponent(id)}`,
    );
    return res.data;
  } catch {
    return null;
  }
}

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
  readonly searchParams: Promise<{
    readonly view?: string;
    readonly step?: string;
    readonly act?: string;
    // `?act=redo` (stage 4, 9a): the judgement it came from, or a reworked plan's note.
    readonly from?: string;
    readonly note?: string;
  }>;
}

export async function ChangeRequestPageContent({ params, searchParams }: PageProps) {
  const { id } = await params;
  const { view, step, act, from, note } = await searchParams;
  const initialAct = controlActOf(act);
  // With `act=redo`, `step` is the step to redo from: a Dispatcher's (design,
  // plan, implementation), or an activity, whose card is opened too.
  const redoAsk = initialAct === 'redo' ? redoAskOf({ step, from, note }) : null;

  const read = await pageRead(
    serverFetch<{ data: CrSnapshot }>(`/api/change-requests/${id}/snapshot`),
  );
  if (!read.ok) return <LoadError className="m-6" what="this change request" error={read.error} />;
  const snapshot = read.data.data;

  // Bypass mode mints the bypass token (a dev person's, from the
  // `rogo.devPerson` cookie); real auth pulls a fresh one for the socket
  // handshake. Either way the browser sees the value as `auth.token`
  // in the Socket.io upgrade.
  const accessToken = await pageAccessToken();

  // env.apiUrl is what the browser reaches; API_URL_INTERNAL is for
  // server-side calls inside docker.
  const browserApiUrl = env.apiUrl;

  // One-surface UX: the page IS whichever surface the CR is in right now —
  // the design review while its L1 human ticket is open, the rail/graph
  // otherwise. A CR's intake happens before it exists (stage 2, chunk 4h), so
  // it is never a surface here. `surfaceFor` is the one derivation; the live
  // hook asks for a re-render of this page only when its answer changes.
  // `?view=pipeline` is the escape hatch to the rail/graph, which is also how
  // the surfaces link back out.
  // A redo link opens the redo dialog, which only the rail/graph surface has.
  const surface = view === 'pipeline' || redoAsk !== null ? 'pipeline' : surfaceFor(snapshot);

  const reviewTicket = surface === 'design-review' ? findDesignReviewTicket(snapshot) : null;
  if (reviewTicket !== null) {
    return (
      <DesignReviewSurface
        apiUrl={browserApiUrl}
        accessToken={accessToken}
        crId={id}
        crNumber={snapshot.changeRequest.crNumber}
        crTitle={snapshot.changeRequest.title}
        ticketId={reviewTicket.id}
      />
    );
  }

  // Best-effort: a request this early rarely has assignment data worth
  // failing the whole page over, so a fetch error just hides the strip.
  const [executionData, workItem] = await Promise.all([
    fetchCrExecutionData(id, snapshot).catch(() => null),
    workItemOf(id),
  ]);

  return (
    <CrLiveView
      snapshot={snapshot}
      accessToken={accessToken}
      apiUrl={browserApiUrl}
      executionData={executionData}
      initialStep={redoAsk === null ? (step ?? null) : redoAsk.activityType}
      initialAct={initialAct}
      redoAsk={redoAsk}
      workItem={workItem}
    />
  );
}
