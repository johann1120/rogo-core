'use client';

// The change request's review follow-ups (design-review-convergence 8.5, kept by
// obligation-list-review-and-scoped-revision decision 5): out-of-scope review findings, proposed as
// Tech debt work items by the "Review follow-ups" System, which a person accepts or declines on
// the Work items page. They are work item proposals, so they are read from the work item
// proposals API, `GET /api/work-item-proposals?changeRequestId=<id>` — every proposal linked to
// the CR, in every status, under the CR's own customer.
//
// `CrFollowUpsProvider` reads them once per page and again whenever an activity record of the
// snapshot moves (a review delivered: it may have filed one). A review card rendered without the
// provider (a component spec, a page that mounts none) shows none; a read that fails keeps what
// was there — the follow-ups are beside the review, never in its way.

import { type WorkItemProposalWire, workItemProposalsResponseSchema } from '@rogo/api-schemas';
import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from 'react';

import { useCr } from '@/change-requests/components/CrContext';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';
import { correlatedFetch } from '@/shared/lib/correlation';

export async function fetchCrFollowUps(
  apiUrl: string,
  accessToken: string,
  crId: string,
  signal?: AbortSignal,
): Promise<WorkItemProposalWire[]> {
  const res = await correlatedFetch(
    `${apiUrl}/api/work-item-proposals?changeRequestId=${encodeURIComponent(crId)}`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      credentials: 'include',
      ...(signal === undefined ? {} : { signal }),
    },
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`review follow-ups failed (${String(res.status)}): ${body}`);
  }
  return workItemProposalsResponseSchema.parse(await res.json()).data;
}

/** What can file a follow-up: any record finishing, failing or starting again. */
export function recordsFingerprint(snapshot: CrSnapshot): string {
  return [...snapshot.crActivityRecords, ...snapshot.phases.flatMap((p) => p.activityRecords)]
    .map((r) => `${r.id}:${r.status}:${r.completedAt ?? ''}`)
    .join('|');
}

const NONE: readonly WorkItemProposalWire[] = [];

const CrFollowUpsContext = createContext<readonly WorkItemProposalWire[] | null>(null);

function useCrFollowUpsRead(snapshot: CrSnapshot): readonly WorkItemProposalWire[] {
  const { crId, apiUrl, accessToken } = useCr();
  const [proposals, setProposals] = useState<readonly WorkItemProposalWire[]>(NONE);
  const fingerprint = recordsFingerprint(snapshot);

  useEffect(() => {
    // No record yet, no review yet: nothing to read.
    if (fingerprint === '') return;
    const controller = new AbortController();
    fetchCrFollowUps(apiUrl, accessToken, crId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setProposals(data);
      },
      () => {
        // Kept as it was.
      },
    );
    return () => {
      controller.abort();
    };
  }, [fingerprint, apiUrl, accessToken, crId]);

  return proposals;
}

/** The page's one read of its follow-ups, below `CrProvider` (it reads `useCr()`). */
export function CrFollowUpsProvider({
  snapshot,
  children,
}: {
  readonly snapshot: CrSnapshot;
  readonly children: ReactNode;
}) {
  const value = useCrFollowUpsRead(snapshot);
  return createElement(CrFollowUpsContext.Provider, { value }, children);
}

/** A fixed value, for a spec. */
export function StaticCrFollowUps({
  proposals,
  children,
}: {
  readonly proposals: readonly WorkItemProposalWire[];
  readonly children: ReactNode;
}) {
  return createElement(CrFollowUpsContext.Provider, { value: proposals }, children);
}

/** The page's follow-up proposals; empty outside a provider, or before the first read. */
export function useCrFollowUps(): readonly WorkItemProposalWire[] {
  return useContext(CrFollowUpsContext) ?? NONE;
}
