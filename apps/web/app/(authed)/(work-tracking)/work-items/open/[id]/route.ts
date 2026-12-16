// The link to a work item from a page that does not know which customer the person has picked —
// the approval page of a `work_item` request (_plans/work-tracking-agent-interface.md, 1.4, 1.5),
// `/work-items/open/<id>`: it opens the Work Items screen on that work item under the work item's
// own customer, since a number (`B-17`) is only a work item within its customer. The customer and
// the number are read from the api, the tenant cookie is set to the customer (the product cleared
// when the customer changes) and the browser is sent to `/work-items?item=<number>`, which opens
// the pane on it. A work item the api does not know lands on the screen as it is.
//
// The redirect's Location is relative: behind the tailnet proxy this handler does not know the
// origin the browser used.

import 'server-only';

import { cookies } from 'next/headers';
import { z } from 'zod';
import { env } from '@/env';
import {
  productCookie,
  TENANT_COOKIE,
  tenantCookie,
} from '@/organization/components/tenant/tenant';
import { auth0 } from '@/organization/lib/auth0';
import { serverFetch } from '@/shared/lib/serverFetch';

export const dynamic = 'force-dynamic';

function sendTo(location: string, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ Location: location });
  for (const cookie of setCookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 307, headers });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return sendTo('/work-items');
  if (!env.authBypass && (await auth0.getSession()) === null) {
    const back = `/work-items/open/${encodeURIComponent(id)}`;
    return sendTo(`/auth/login?returnTo=${encodeURIComponent(back)}`);
  }
  let owner: { customerId: string; displayNumber: string };
  try {
    const answer = await serverFetch<{ data: { customerId: string; displayNumber: string } }>(
      `/api/work-items/${encodeURIComponent(id)}/customer`,
    );
    owner = answer.data;
  } catch {
    return sendTo('/work-items');
  }
  const jar = await cookies();
  const current = jar.get(TENANT_COOKIE)?.value ?? null;
  return sendTo(
    `/work-items?item=${encodeURIComponent(owner.displayNumber)}`,
    current === owner.customerId
      ? [tenantCookie(owner.customerId)]
      : [tenantCookie(owner.customerId), productCookie(null)],
  );
}
