import 'server-only';

import type { SystemStatusReport } from '@rogo/api-schemas';

import { serverFetch } from '@/shared/lib/serverFetch';

import { SystemStatusBannerView } from './SystemStatusBannerView';

// "The app says when it cannot work, and why" — one line per failed check,
// each linking to where it is fixed (`_plans/system-processing-status.md`
// Phase 3).
//
// It renders in the authed shell, so it is on every page: a `down` system
// refuses new work, and the operator must not have to go looking for the
// reason. The api caches the report behind a short TTL and drops that cache on
// every assignment write, so this costs one query per few seconds, and a fix
// clears the banner on the next navigation rather than seconds later.
//
// This half only fetches; `SystemStatusBannerView` is what it renders.
export async function SystemStatusBanner() {
  let report: SystemStatusReport;
  try {
    const res = await serverFetch<{ data: SystemStatusReport }>('/api/system-status');
    report = res.data;
  } catch {
    // The banner is a messenger. An api that cannot answer is already visible
    // as a broken page; a shell that refuses to render because its banner
    // failed would take the pages that FIX the problem down with it.
    return null;
  }
  return <SystemStatusBannerView report={report} />;
}
