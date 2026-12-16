// The page an agent's approval link opens, `<WEB_ORIGIN>/approvals/<id>`
// (_plans/change-request-agent-interface.md, 2.5): the request read once on the server, then the
// client view, which approves or rejects it. A request the api does not know is a 404. A visit
// with no session is sent to sign in and back here by `proxy.ts`, before this page renders.

import type { ApprovalRequestWire } from '@rogo/api-schemas';

import { ApprovalRequest } from '@/change-requests/components/ApprovalRequest';
import { LoadError } from '@/shared/components/ui/load-error';
import { pageRead } from '@/shared/lib/pageRead';
import { serverFetch } from '@/shared/lib/serverFetch';

interface PageProps {
  readonly params: Promise<{ readonly id: string }>;
}

export default async function ApprovalPage({ params }: PageProps) {
  const { id } = await params;
  const read = await pageRead(
    serverFetch<{ data: ApprovalRequestWire }>(`/api/agent-approvals/${encodeURIComponent(id)}`),
  );
  if (!read.ok) return <LoadError what="this approval request" error={read.error} />;
  return <ApprovalRequest initial={read.data.data} />;
}
