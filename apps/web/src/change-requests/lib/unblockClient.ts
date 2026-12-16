// `unblock_cr` and who paused it, from the CR page (_plans/dispatcher-keeps-work-moving.md 4.4):
// what to do about a stuck or failed run (`read`), doing it (`act`, the person's click its
// approval), and whether a pause is the Dispatcher's (with its reason) or a person's.

import type { CrPause, UnblockMode, UnblockResult } from '@rogo/api-schemas';
import { type BrowserApi, browserFetch } from '@/shared/lib/browserApi';

export async function runUnblock(
  api: BrowserApi,
  crId: string,
  mode: UnblockMode,
): Promise<UnblockResult> {
  const envelope = await browserFetch<{ data: UnblockResult }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/unblock`,
    { method: 'POST', body: JSON.stringify({ mode }) },
  );
  return envelope.data;
}

export async function fetchCrPause(api: BrowserApi, crId: string): Promise<CrPause> {
  const envelope = await browserFetch<{ data: CrPause }>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/pause`,
  );
  return envelope.data;
}
