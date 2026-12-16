// A CR's run audit from the browser (_plans/cr-retro/run-audit-service.md, 5.2): its latest
// audit, or that it is pending or not recorded.

import type { RunAuditResponse } from '@rogo/api-schemas';

import { type BrowserApi, browserFetch } from '../../shared/lib/browserApi';

interface Envelope<T> {
  data: T;
}

export async function fetchRunAudit(api: BrowserApi, crId: string): Promise<RunAuditResponse> {
  const envelope = await browserFetch<Envelope<RunAuditResponse>>(
    api,
    `/api/change-requests/${encodeURIComponent(crId)}/run-audit`,
  );
  return envelope.data;
}
