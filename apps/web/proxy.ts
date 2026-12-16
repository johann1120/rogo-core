// Next.js 16 framework convention (renamed from middleware.ts).
// Runs on the Node.js runtime only — Edge is NOT supported in proxy.ts.
// Auth0 v4 plugs into the exported `proxy` function and auto-mounts the
// full /auth/* route set (login, logout, callback, profile, access-token, ...).
// A link sent to a person (an approval link) visited with no session signs in
// first and comes back to the link (`signInReturn.ts`).

import type { NextRequest } from 'next/server';

import { auth0 } from '@/organization/lib/auth0';
import { signInFirst } from '@/organization/lib/signInReturn';

export async function proxy(request: NextRequest) {
  const response = await auth0.middleware(request);
  return (await signInFirst(request)) ?? response;
}

export const config = {
  matcher: [
    // Exclude Next internals + static assets + metadata files.
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)',
  ],
};
