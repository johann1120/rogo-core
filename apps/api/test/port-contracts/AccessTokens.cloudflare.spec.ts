import { randomUUID } from 'node:crypto';
import { type CryptoKey, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { accessIssuer } from '../../src/organization/core/ports/AccessTokens.port.js';
import { CloudflareAccessTokens } from '../../src/organization/infrastructure/cloudflare/CloudflareAccessTokens.js';
import { type AccessTokenClaims, describeAccessTokens } from './AccessTokens.contract.js';

interface Pair {
  kid: string;
  privateKey: CryptoKey;
  jwk: JWK;
}

async function pair(): Promise<Pair> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const kid = randomUUID();
  return { kid, privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'RS256' } };
}

describeAccessTokens('CloudflareAccessTokens over local keys', async () => {
  let published = [await pair()];
  let unavailable = false;
  let now = new Date();
  const tokens = new CloudflareAccessTokens({
    keys: () =>
      unavailable
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ keys: published.map((entry) => entry.jwk) }),
    now: () => now,
    refetchAfterMs: 0,
  });
  const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
  const sign = async (claims: AccessTokenClaims, key: Pair) => {
    const issued = claims.issuedAt ?? new Date(now.getTime() - 1000);
    return new SignJWT({
      ...(claims.email !== undefined && { email: claims.email }),
      ...(claims.commonName !== undefined && { common_name: claims.commonName }),
      type: 'app',
    })
      .setProtectedHeader({ alg: 'RS256', kid: key.kid })
      .setIssuer(accessIssuer(claims.team))
      .setAudience(claims.audience)
      .setSubject(claims.sub ?? (claims.commonName === undefined ? randomUUID() : ''))
      .setIssuedAt(seconds(issued))
      .setNotBefore(seconds(claims.notBefore ?? issued))
      .setExpirationTime(seconds(claims.expiresAt ?? new Date(issued.getTime() + 3_600_000)))
      .sign(key.privateKey);
  };
  return {
    tokens,
    sign: async (claims) => {
      const current = published.at(-1);
      if (!current) throw new Error('No key');
      return sign(claims, current);
    },
    signWithUnknownKey: async (claims) => sign(claims, await pair()),
    rotate: async (keepPrevious) => {
      published = [...(keepPrevious ? published.slice(-1) : []), await pair()];
    },
    failKeys: (value) => {
      unavailable = value;
    },
    setNow: (value) => {
      now = value;
    },
  };
});
