// A bypass stack's dev person (_plans/mvp-rework/12-authorize-by-permissions.md, A1, "Dev seams"):
// the `rogo.devPerson=<sub>` cookie, set by hand in a browser profile, makes every call this browser
// makes that person's. The token `bypass:<sub>` is the one value REST, SSR and the socket
// handshake all carry (the api parses it under AUTH_BYPASS only, and `DevGrants` gives the sub its
// role). No cookie, or a malformed one: the fixed dev person (`bypass`), as before.
//
// Server-only: AUTH_BYPASS is a server env (`NEXT_PUBLIC_*` is forbidden), so the token is read
// here and handed to the browser as a prop — never computed in the browser.

import 'server-only';

import { cookies } from 'next/headers';

export const DEV_PERSON_COOKIE = 'rogo.devPerson';

const BYPASS = 'bypass';
// The api's own rule (`apps/api/src/shared/core/domain/dev-person.ts`); a machine subject is refused
// there and here.
const DEV_SUB = /^[A-Za-z0-9._@|+-]{1,100}$/;

export function devPersonOf(cookie?: string): string | null {
  if (cookie === undefined || !DEV_SUB.test(cookie) || cookie.endsWith('@clients')) return null;
  return cookie;
}

export function bypassTokenOf(cookie?: string): string {
  const sub = devPersonOf(cookie);
  return sub === null ? BYPASS : `${BYPASS}:${sub}`;
}

// The bypass token for this request's browser, and the dev person it names (null: the fixed one).
export async function devBypass(): Promise<{ token: string; person: string | null }> {
  const store = await cookies();
  const cookie = store.get(DEV_PERSON_COOKIE)?.value;
  return { token: bypassTokenOf(cookie), person: devPersonOf(cookie) };
}
