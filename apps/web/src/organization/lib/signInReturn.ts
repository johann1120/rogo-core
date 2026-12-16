// A link sent to a person — an agent's approval link, `/approvals/<id>` — must survive the sign-in
// it may need (_plans/change-request-agent-interface.md, 2.5). The authed layout sends a visit
// with no session to `/auth/login` with no way back, so for these paths `proxy.ts` sends it to
// sign in first, with `returnTo` set to the link, before the layout runs. Every other path keeps
// the layout's behaviour.
//
// The Location is relative, as the proposal link's is (`work-item-proposals/[id]/route.ts`):
// behind the tailnet proxy the request's own origin is not the one the browser used.

import type { NextRequest } from 'next/server';

import { env } from '@/env';
import { auth0 } from '@/organization/lib/auth0';

// The paths a person reaches from a link and must come back to after signing in.
const LINK_PATHS: readonly RegExp[] = [/^\/approvals\/[^/]+\/?$/];

export function isLinkPath(pathname: string): boolean {
  return LINK_PATHS.some((path) => path.test(pathname));
}

// The sign-in redirect for a link visited with no session; null when the visit goes on as it is.
export async function signInFirst(request: NextRequest): Promise<Response | null> {
  const { pathname, search } = request.nextUrl;
  if (env.authBypass || !isLinkPath(pathname)) return null;
  if ((await auth0.getSession(request)) !== null) return null;
  const back = `${pathname}${search}`;
  return new Response(null, {
    status: 307,
    headers: { Location: `/auth/login?returnTo=${encodeURIComponent(back)}` },
  });
}
