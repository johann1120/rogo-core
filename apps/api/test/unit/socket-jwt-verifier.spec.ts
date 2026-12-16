// The Socket.io JWT verifier (createSocketJwtVerifier). Runs against a
// LOCALLY-signed key set — `generateKeyPair` + `createLocalJWKSet`, no network,
// no Auth0 tenant — which is the whole reason the module is a factory rather
// than a module-level `createRemoteJWKSet`. Asserts:
//   - a valid token resolves to { sub } (and picks up `email` only when present);
//   - wrong audience, wrong issuer, expired, malformed, and a token signed by a
//     key absent from the JWKS each reject;
//   - an issuer configured WITHOUT a trailing slash still verifies, because
//     Auth0 mints `iss` with one and `jose` compares it verbatim;
//   - an Auth0 machine token (a system, stage 4 chunk 11) is refused, and the
//     handshake with it is refused at connect.

import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
  SignJWT,
} from 'jose';
import type { Socket } from 'socket.io';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSocketJwtVerifier } from '../../src/platform/features/middleware/socketJwtVerifier.js';
import { socketAuthMiddleware } from '../../src/shared/infrastructure/events/realtime/socketAuthMiddleware.js';

// Auth0's own shape: issuer carries the trailing slash in `iss`.
const ISSUER = 'https://rogo.eu.auth0.com/';
const AUDIENCE = 'https://api.rogorails.com';
const KID = 'test-key-1';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

let privateKey: PrivateKey;
let jwks: JWTVerifyGetKey;
let strangerKey: PrivateKey;

async function mint(
  claims: Record<string, unknown>,
  overrides: {
    issuer?: string;
    audience?: string;
    expiry?: string | number;
    key?: PrivateKey;
  } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuedAt()
    .setIssuer(overrides.issuer ?? ISSUER)
    .setAudience(overrides.audience ?? AUDIENCE)
    .setExpirationTime(overrides.expiry ?? '2h')
    .sign(overrides.key ?? privateKey);
}

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  const publicJwk = await exportJWK(pair.publicKey);
  const keySet: JSONWebKeySet = { keys: [{ ...publicJwk, kid: KID, alg: 'RS256' }] };
  jwks = createLocalJWKSet(keySet);

  // Signs with the same `kid` but a key the JWKS has never seen — the shape a
  // forged token takes.
  strangerKey = (await generateKeyPair('RS256', { extractable: true })).privateKey;
});

describe('createSocketJwtVerifier', () => {
  it('resolves a valid token to its subject', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(verify(await mint({ sub: 'auth0|alice' }))).resolves.toEqual({
      sub: 'auth0|alice',
    });
  });

  it('carries `email` through when the tenant adds it as a custom claim', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(
      verify(await mint({ sub: 'auth0|alice', email: 'alice@example.com' })),
    ).resolves.toEqual({ sub: 'auth0|alice', email: 'alice@example.com' });
  });

  it('verifies when AUTH0_ISSUER is configured WITHOUT a trailing slash', async () => {
    // The env var is validated as a bare URL, so this is a legal configuration;
    // the token still says `https://rogo.eu.auth0.com/`. Un-normalised, this is
    // the case that rejects every valid token in production.
    const verify = createSocketJwtVerifier({
      issuer: 'https://rogo.eu.auth0.com',
      audience: AUDIENCE,
      jwks,
    });

    await expect(verify(await mint({ sub: 'auth0|alice' }))).resolves.toMatchObject({
      sub: 'auth0|alice',
    });
  });

  it('rejects a token minted for another audience', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(
      verify(await mint({ sub: 'auth0|alice' }, { audience: 'https://someone-else' })),
    ).rejects.toThrow();
  });

  it('rejects a token from another issuer', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(
      verify(await mint({ sub: 'auth0|alice' }, { issuer: 'https://evil.example.com/' })),
    ).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    // Well past the clock tolerance.
    await expect(verify(await mint({ sub: 'auth0|alice' }, { expiry: '-1h' }))).rejects.toThrow();
  });

  it('rejects a malformed token', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(verify('not-a-jwt')).rejects.toThrow();
    await expect(verify('')).rejects.toThrow();
  });

  it('rejects a token signed by a key the JWKS does not hold', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(
      verify(await mint({ sub: 'auth0|alice' }, { key: strangerKey })),
    ).rejects.toThrow();
  });

  it('rejects a token with no subject', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(verify(await mint({}))).rejects.toThrow(/subject/);
  });

  // A system reads nothing live (detailed-design-stage4.md, 11): whatever system it names.
  it('rejects an Auth0 machine token', async () => {
    const verify = createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks });

    await expect(verify(await mint({ sub: 'pm-client@clients' }))).rejects.toThrow(/machine/);
  });

  it('refuses a system at connect: the handshake gets unauthorized and no user', async () => {
    const connect = socketAuthMiddleware(
      createSocketJwtVerifier({ issuer: ISSUER, audience: AUDIENCE, jwks }),
    );
    const handshake = async (token: string) => {
      const socket = { handshake: { auth: { token }, headers: {} }, data: {} };
      const refusal = await new Promise<Error | undefined>((resolve) => {
        connect(socket as unknown as Socket, resolve);
      });
      return { refusal, user: (socket.data as { user?: unknown }).user };
    };

    const system = await handshake(await mint({ sub: 'pm-client@clients' }));
    expect(system.refusal?.message).toBe('unauthorized');
    expect(system.user).toBeUndefined();

    const person = await handshake(await mint({ sub: 'auth0|alice' }));
    expect(person.refusal).toBeUndefined();
    expect(person.user).toEqual({ sub: 'auth0|alice' });
  });
});
