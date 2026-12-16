// A bypass stack's way of being a different person (_plans/mvp-rework/12-authorize-by-permissions.md,
// A1, "Dev seams"): the web reads a `rogo.devPerson=<sub>` cookie and sends the bypass token
// `bypass:<sub>` — one value on REST, SSR and the socket handshake — and the api takes the person
// from it. Plain `bypass` (or anything else) is the fixed dev person, as before.
//
// Bypass only: the REST middleware and the socket middleware read it only when AUTH_BYPASS is on,
// which the api refuses in production. A machine subject (`…@clients`) is refused here: acting as a
// System on a bypass stack is `x-rogo-dev-system`'s, a separate seam.

export const DEV_BYPASS_SUB = 'dev-bypass-user';

const PREFIX = 'bypass:';
// What a dev person's sub may hold: an Auth0-like `provider|id`, an e-mail, a plain name.
const DEV_SUB = /^[A-Za-z0-9._@|+-]{1,100}$/;

// The person a bypass token names; null when it names none (plain `bypass`, a malformed sub, a
// machine subject).
export function devPersonOfToken(token?: string): string | null {
  if (token?.startsWith(PREFIX) !== true) return null;
  const sub = token.slice(PREFIX.length);
  if (!DEV_SUB.test(sub) || sub.endsWith('@clients')) return null;
  return sub;
}

// The bearer token of an `Authorization` header, or undefined.
export function bearerOf(header: string | undefined): string | undefined {
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
}
