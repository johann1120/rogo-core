// The Dispatcher from the browser (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c
// and 8): its report for the customer in the header (`GET /api/dispatch`), one change request's
// inputs check before a person continues a waiting step (`GET /api/dispatch/change-requests/:id/
// check`), a dismissal ("not now", until the finding's facts change), the switch (Acts on its
// own: Off / On), and "these may run together" (_plans/functional-areas/
// functional-area-hierarchy.md, Phase 5, 5.4): the permissions in force, a grant per pair (on the
// scope the person saw), a revoke, and a person's release of a completed change request whose
// pull request will not merge. A finding's own acts are its offers (`ItemOffers`).
//
// Live: the Dispatcher tells the customer's room (`in-flight:<customerId>`, `lib/inFlightClient`)
// with the subject `dispatch`; a page holding that room re-reads the report on it.

import type {
  DispatchPermission,
  DispatchPermissionAsk,
  DispatchReport,
  InputsCheck,
  NextToRunMode,
  NextToRunResult,
} from '@rogo/api-schemas';
import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

/** What the Dispatcher reports for one customer: next, out of date, overlaps, and what it did. */
export async function fetchDispatchReport(
  api: BrowserApi,
  customerId: string,
): Promise<DispatchReport> {
  const envelope = await browserFetch<Envelope<DispatchReport>>(
    api,
    `/api/dispatch?customerId=${encodeURIComponent(customerId)}`,
  );
  return envelope.data;
}

/**
 * One change request's out-of-date finding, for the inputs check above a waiting step (R16).
 * `fresh` fetches its repository first (within the api's deadline; past it, the last fetch is
 * used and `fetchedAt` says when that was).
 */
export async function fetchInputsCheck(
  api: BrowserApi,
  changeRequestId: string,
  { fresh }: { readonly fresh: boolean },
): Promise<InputsCheck> {
  const envelope = await browserFetch<Envelope<InputsCheck>>(
    api,
    `/api/dispatch/change-requests/${encodeURIComponent(changeRequestId)}/check?fresh=${fresh ? '1' : '0'}`,
  );
  return envelope.data;
}

/** "Not now": the finding is hidden until its facts change (its key names them). */
export async function dismissFinding(
  api: BrowserApi,
  customerId: string,
  findingKey: string,
): Promise<void> {
  await browserFetch<undefined>(api, '/api/dispatch/dismiss', {
    method: 'POST',
    body: JSON.stringify({ customerId, findingKey }),
  });
}

/** The switch, Acts on its own: Off / On. Answers the report as it now is, the change logged. */
export async function setDispatchActs(
  api: BrowserApi,
  customerId: string,
  acts: boolean,
): Promise<DispatchReport> {
  const envelope = await browserFetch<Envelope<DispatchReport>>(api, '/api/dispatch/settings', {
    method: 'PUT',
    body: JSON.stringify({ customerId, acts }),
  });
  return envelope.data;
}

/**
 * A pair a person lets run together: the later one runs beside the earlier one. `declared`: the
 * later one's functional areas as the report showed them (`permission.declared`); sent
 * with the grant, which the api refuses `SCOPE_CHANGED` when they are no longer its scope.
 */
export type AllowPair = Pick<
  DispatchPermissionAsk,
  'earlierChangeRequestId' | 'laterChangeRequestId'
> & { readonly declared?: readonly string[] | undefined };

/**
 * The customer's permissions in force, oldest first: not revoked, not lapsed, and both change
 * requests still work (the api leaves the rest out).
 */
export async function fetchDispatchPermissions(
  api: BrowserApi,
  customerId: string,
): Promise<DispatchPermission[]> {
  const envelope = await browserFetch<Envelope<DispatchPermission[]>>(
    api,
    `/api/dispatch/permissions?customerId=${encodeURIComponent(customerId)}`,
  );
  return envelope.data;
}

/**
 * Allow together: one grant per pair (a held change request may wait for several). Each is its
 * own call; the first refusal rejects, the grants before it stay.
 */
export async function allowTogether(
  api: BrowserApi,
  customerId: string,
  pairs: readonly AllowPair[],
): Promise<void> {
  for (const pair of pairs) {
    await browserFetch<Envelope<DispatchPermission>>(api, '/api/dispatch/permissions', {
      method: 'POST',
      body: JSON.stringify({
        customerId,
        earlierChangeRequestId: pair.earlierChangeRequestId,
        laterChangeRequestId: pair.laterChangeRequestId,
        // What the person saw: a grant on a scope that moved since is refused.
        ...(pair.declared !== undefined && { declared: pair.declared }),
      }),
    });
  }
}

/** Revoke a permission: the later one waits again while they overlap. */
export async function revokeDispatchPermission(
  api: BrowserApi,
  customerId: string,
  permissionId: string,
): Promise<void> {
  await browserFetch<undefined>(
    api,
    `/api/dispatch/permissions/${encodeURIComponent(permissionId)}?customerId=${encodeURIComponent(customerId)}`,
    { method: 'DELETE' },
  );
}

/**
 * Release (won't merge): a completed change request whose pull request closed unmerged stops
 * holding what waits for it, as if its merge were seen.
 */
export async function releaseUnmerged(
  api: BrowserApi,
  customerId: string,
  changeRequestId: string,
): Promise<void> {
  await browserFetch<undefined>(api, '/api/dispatch/released', {
    method: 'POST',
    body: JSON.stringify({ customerId, changeRequestId }),
  });
}

/**
 * `next_to_run` (_plans/dispatcher-keeps-work-moving.md 4.4): which held change request of the
 * customer moves next and how (`read`), or moving it (`act`, the person's click its approval).
 */
export async function runNextToRun(
  api: BrowserApi,
  customerId: string,
  mode: NextToRunMode,
): Promise<NextToRunResult> {
  const envelope = await browserFetch<Envelope<NextToRunResult>>(api, '/api/dispatch/next-to-run', {
    method: 'POST',
    body: JSON.stringify({ customerId, mode }),
  });
  return envelope.data;
}
