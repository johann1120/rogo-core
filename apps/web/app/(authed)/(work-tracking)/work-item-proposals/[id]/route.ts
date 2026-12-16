// The link a bot gives for a proposed work item, `<WEB_ORIGIN>/work-item-proposals/<id>`
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.9): it opens the Work items page on
// that proposal under the proposal's own customer, so the operator never lands on another
// customer's page. The proposal's customer is read from the api, the tenant cookie is set to it
// (the product cleared when the customer changes) and the browser is sent to
// `/work-items?proposal=<id>`, which opens the proposals dialog with that proposal selected. A
// proposal the api does not know lands in that dialog, which says so.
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
  const page = `/work-items?proposal=${encodeURIComponent(id)}`;
  if (!env.authBypass && (await auth0.getSession()) === null) {
    const back = `/work-item-proposals/${encodeURIComponent(id)}`;
    return sendTo(`/auth/login?returnTo=${encodeURIComponent(back)}`);
  }
  let customerId: string;
  try {
    const answer = await serverFetch<{ data: { customerId: string } }>(
      `/api/work-item-proposals/${encodeURIComponent(id)}/customer`,
    );
    customerId = answer.data.customerId;
  } catch {
    return sendTo(page);
  }
  const jar = await cookies();
  const current = jar.get(TENANT_COOKIE)?.value ?? null;
  return sendTo(
    page,
    current === customerId
      ? [tenantCookie(customerId)]
      : [tenantCookie(customerId), productCookie(null)],
  );
}
