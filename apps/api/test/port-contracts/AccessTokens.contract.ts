import { beforeEach, describe, expect, it } from 'vitest';
import type { AccessTokens } from '../../src/organization/core/ports/AccessTokens.port.js';

export interface AccessTokenClaims {
  team: string;
  audience: string | string[];
  email?: string;
  sub?: string;
  commonName?: string;
  issuedAt?: Date;
  notBefore?: Date;
  expiresAt?: Date;
}

export interface AccessTokensHarness {
  tokens: AccessTokens;
  sign(claims: AccessTokenClaims): Promise<string> | string;
  signWithUnknownKey(claims: AccessTokenClaims): Promise<string> | string;
  rotate(keepPrevious: boolean): Promise<void> | void;
  failKeys(unavailable: boolean): void;
  setNow(now: Date): void;
}

const application = { accessTeam: 'acme', accessAudience: 'aud-acme' };
const now = new Date('2026-12-16T10:00:00.000Z');
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
const person = { team: 'acme', audience: 'aud-acme', email: 'Ada@Example.com' };

export function describeAccessTokens(
  name: string,
  setup: () => AccessTokensHarness | Promise<AccessTokensHarness>,
) {
  describe(`AccessTokens — ${name}`, () => {
    let h: AccessTokensHarness;
    beforeEach(async () => {
      h = await setup();
      h.setNow(now);
    });
    const refused = async (token: string, reason?: string) => {
      await expect(h.tokens.verify(token, application)).rejects.toMatchObject({
        code: 'INVALID_TOKEN',
        ...(reason && { reason }),
      });
    };

    it('names the person of a valid token by a lower-cased email', async () => {
      expect(await h.tokens.verify(await h.sign(person), application)).toEqual({
        email: 'ada@example.com',
      });
      const several = await h.sign({ ...person, audience: ['aud-other', 'aud-acme'] });
      expect(await h.tokens.verify(several, application)).toEqual({ email: 'ada@example.com' });
    });

    it('refuses another audience and another issuer', async () => {
      await refused(await h.sign({ ...person, audience: 'aud-other' }), 'audience');
      await refused(await h.sign({ ...person, audience: ['aud-other'] }), 'audience');
      await refused(await h.sign({ ...person, team: 'other' }));
    });

    it('holds a token to its whole validity window', async () => {
      await refused(
        await h.sign({ ...person, issuedAt: minutes(-120), expiresAt: minutes(-1) }),
        'expired',
      );
      await refused(
        await h.sign({ ...person, issuedAt: minutes(-1), notBefore: minutes(5) }),
        'not_yet_valid',
      );
      await refused(await h.sign({ ...person, issuedAt: minutes(5) }), 'not_yet_valid');
      const token = await h.sign({ ...person, issuedAt: minutes(-1), expiresAt: minutes(10) });
      await h.tokens.verify(token, application);
      h.setNow(minutes(11));
      await refused(token, 'expired');
    });

    it('refuses a service-only token and one that names no person', async () => {
      await refused(
        await h.sign({ team: 'acme', audience: 'aud-acme', commonName: 'client.access' }),
        'service_token',
      );
      await refused(await h.sign({ ...person, commonName: 'client.access' }), 'service_token');
      await refused(await h.sign({ team: 'acme', audience: 'aud-acme' }), 'service_token');
      await refused(await h.sign({ ...person, sub: '' }), 'service_token');
    });

    it('refuses a token it cannot prove', async () => {
      await refused(await h.signWithUnknownKey(person), 'signature');
      await refused('not-a-token');
      await refused('');
      const token = await h.sign(person);
      await refused(`${token.slice(0, -4)}AAAA`);
    });

    it('follows a key rotation and drops a retired key', async () => {
      const old = await h.sign(person);
      await h.tokens.verify(old, application);
      await h.rotate(true);
      const fresh = await h.sign(person);
      expect(await h.tokens.verify(fresh, application)).toEqual({ email: 'ada@example.com' });
      await h.tokens.verify(old, application);
      await h.rotate(false);
      const newest = await h.sign(person);
      expect(await h.tokens.verify(newest, application)).toEqual({ email: 'ada@example.com' });
      await refused(old, 'signature');
    });

    it('says the keys are unavailable instead of refusing the person', async () => {
      h.failKeys(true);
      await expect(h.tokens.verify(await h.sign(person), application)).rejects.toMatchObject({
        code: 'KEYS_UNAVAILABLE',
      });
    });
  });
}
