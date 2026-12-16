// The merge conflict tool's routes, from the browser (_plans/merge-conflict-with-main.md 4.1):
// read the change request's open merge conflict, decide one conflict, ask Claude again, merge.
// A refusal arrives as a `BrowserApiError` carrying the api's sentence and code
// (`BASE_CONFLICT_CHANGED`, `UNDECIDED`, `NO_OPEN_BASE_CONFLICT`, `DECISION_REFUSED`, …).

import type {
  BaseConflictMerged,
  BaseConflictView,
  ConflictDecisionOutcome,
} from '@rogo/api-schemas';

import { type BrowserApi, BrowserApiError, browserFetch } from '@/shared/lib/browserApi';

function base(crId: string): string {
  return `/api/change-requests/${encodeURIComponent(crId)}/base-conflict`;
}

/** The open merge conflict whole; null when the change request has none open. */
export async function fetchBaseConflict(
  api: BrowserApi,
  crId: string,
): Promise<BaseConflictView | null> {
  try {
    const envelope = await browserFetch<{ data: BaseConflictView }>(api, base(crId));
    return envelope.data;
  } catch (error) {
    if (error instanceof BrowserApiError && error.status === 404) return null;
    throw error;
  }
}

/** A person's decision on one conflict; the merge conflict as it now stands. */
export async function decideConflict(
  api: BrowserApi,
  crId: string,
  ask: {
    readonly baseConflictId: string;
    readonly itemId: string;
    readonly outcome: ConflictDecisionOutcome;
    readonly text?: string;
  },
): Promise<BaseConflictView> {
  const { itemId, ...body } = ask;
  const envelope = await browserFetch<{ data: BaseConflictView }>(
    api,
    `${base(crId)}/items/${encodeURIComponent(itemId)}/decision`,
    { method: 'POST', body: JSON.stringify(body) },
  );
  return envelope.data;
}

/** Claude asked again, after its proposal failed; the merge conflict as it now stands. */
export async function proposeAgain(
  api: BrowserApi,
  crId: string,
  baseConflictId: string,
): Promise<BaseConflictView> {
  const envelope = await browserFetch<{ data: BaseConflictView }>(api, `${base(crId)}/propose`, {
    method: 'POST',
    body: JSON.stringify({ baseConflictId }),
  });
  return envelope.data;
}

/** The merge written and pushed, then Resume. */
export async function mergeBaseConflict(
  api: BrowserApi,
  crId: string,
  baseConflictId: string,
): Promise<BaseConflictMerged> {
  const envelope = await browserFetch<{ data: BaseConflictMerged }>(api, `${base(crId)}/merge`, {
    method: 'POST',
    body: JSON.stringify({ baseConflictId }),
  });
  return envelope.data;
}
