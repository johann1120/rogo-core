// Verifies an Auth0 access token presented on a Socket.io handshake. Lives
// beside its HTTP sibling `auth.ts` because the two share issuer, audience and
// JWKS and change together: a socket must accept exactly the tokens HTTP
// accepts, less a system's (stage 4, 11). `express-oauth2-jwt-bearer` exports only Express-shaped handlers, so
// it cannot verify a bare token — this reaches for `jose`, the library that
// package itself verifies with.

import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { isMachineSubject } from '../../../organization/core/ports/Actors.port.js';
import type { SocketAuthVerifier } from '../../../shared/infrastructure/events/realtime/socketAuthMiddleware.js';

// Auth0 emits `iss` WITH a trailing slash, but `env.ts` validates AUTH0_ISSUER
// as a bare URL, so the configured value may or may not carry one. The HTTP
// path never notices — `express-oauth2-jwt-bearer` takes `issuerBaseURL` and
// normalises internally — and `jose` does neither, comparing `iss` verbatim.
// Without this, every valid token is rejected as a bare `unauthorized`: the
// exact symptom this module exists to fix.
export function normaliseIssuer(issuer: string): string {
  return issuer.endsWith('/') ? issuer : `${issuer}/`;
}

// Tokens minted a little ahead of our clock should not fail; anything larger is
// a real expiry.
const CLOCK_TOLERANCE_SECONDS = 5;

export interface SocketJwtVerifierOptions {
  issuer: string;
  audience: string;
  // Injected by the unit spec with a local key set so it runs without network.
  // Production leaves it unset and gets the remote JWKS, fetched and cached by
  // `jose` behind the one instance this factory builds.
  jwks?: JWTVerifyGetKey;
}

export function createSocketJwtVerifier({
  issuer,
  audience,
  jwks,
}: SocketJwtVerifierOptions): SocketAuthVerifier {
  const normalisedIssuer = normaliseIssuer(issuer);
  const keys = jwks ?? createRemoteJWKSet(new URL('.well-known/jwks.json', normalisedIssuer));

  return async (token: string) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer: normalisedIssuer,
      audience,
      // Pinned so the socket path's guarantees are the HTTP path's, not merely
      // similar to them.
      algorithms: ['RS256'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });

    if (payload.sub === undefined || payload.sub === '') {
      throw new Error('token has no subject');
    }
    // A system reads nothing live (stage 4, 11; `rule.systems-default-deny`): an Auth0
    // machine token is refused here, whatever system it names, before any room is joined.
    if (isMachineSubject(payload.sub)) {
      throw new Error('a machine token opens no socket');
    }

    // `email` is absent from a standard Auth0 API-audience access token unless
    // a custom claim adds it. `SocketUser.email` is optional for that reason —
    // reading it here is not a promise that it arrives. Under
    // `exactOptionalPropertyTypes` the key is omitted rather than set to
    // undefined.
    const email = payload['email'];

    return typeof email === 'string' ? { sub: payload.sub, email } : { sub: payload.sub };
  };
}
