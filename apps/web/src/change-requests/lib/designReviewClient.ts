// Thin fetch wrappers for the design-review routes
// (apps/api/src/change-requests/features/design-review/design-review.routes.ts). Sits beside
// `agentSessionClient.ts` and keeps its auth posture and its error-envelope
// convention: surface `{ error: { code, message, remediation } }` with the
// MACHINE CODE left in the message, because callers branch on it — the review
// surface treats `STALE_REVISION` and `TICKET_ALREADY_RESOLVED` (both 409) as
// "re-read the state", not as a retryable blip.

import type { DesignReviewVerdict } from '@rogo/api-schemas';

import type { DesignReviewStatePayload } from '@/change-requests/components/design-review/reviewTypes';
import { correlatedFetch } from '@/shared/lib/correlation';

function reviewUrl(apiUrl: string, crId: string, ticketId: string, suffix: string): string {
  return `${apiUrl}/api/change-requests/${crId}/tickets/${ticketId}/design-review${suffix}`;
}

async function failure(res: Response, action: string): Promise<never> {
  let detail = `${action} failed (${String(res.status)})`;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; remediation?: string };
    };
    const envelope = body.error;
    if (envelope) {
      const code = envelope.code === undefined ? '' : `${envelope.code}: `;
      detail = `${action} failed: ${code}${envelope.message ?? String(res.status)}`;
      if (envelope.remediation !== undefined) detail += ` — ${envelope.remediation}`;
    }
  } catch {
    // non-JSON error body (a proxy 502 with HTML); keep the status message
  }
  throw new Error(detail);
}

/** GET …/design-review/state — the redline, the questions, any posted verdict. */
export async function fetchDesignReviewState(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
  signal?: AbortSignal,
): Promise<DesignReviewStatePayload> {
  const res = await correlatedFetch(reviewUrl(apiUrl, crId, ticketId, '/state'), {
    headers: { Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
    ...(signal === undefined ? {} : { signal }),
  });
  if (!res.ok) return failure(res, 'load design review');
  const body = (await res.json()) as { data: DesignReviewStatePayload };
  return body.data;
}

/** POST …/design-review/verdict — 202 on success, 409 on a stale revision. */
export async function postDesignReviewVerdict(
  apiUrl: string,
  accessToken: string,
  crId: string,
  ticketId: string,
  verdict: DesignReviewVerdict,
): Promise<void> {
  const res = await correlatedFetch(reviewUrl(apiUrl, crId, ticketId, '/verdict'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${accessToken}` },
    credentials: 'include',
    body: JSON.stringify(verdict),
  });
  if (!res.ok) return failure(res, 'submit verdict');
}
