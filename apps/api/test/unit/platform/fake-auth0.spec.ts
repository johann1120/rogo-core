// The editor bridge's test seams (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1): the fake
// Auth0 tenant answers the device flow and refresh as Auth0 does — pending, approved, denied and
// expired device codes, rotation with reuse detection, a reuse leeway, scripted refusals, expiring
// access tokens — and the in-memory token store keeps the refresh token a sign-in leaves.

import { afterEach, describe, expect, it } from 'vitest';

import { DEVICE_CODE_GRANT, type FakeAuth0, startFakeAuth0 } from '../../_helpers/fake-auth0.js';
import { InMemoryTokenStore } from '../../_helpers/in-memory-token-store.js';
import { closeLoopbackServers } from '../../_helpers/loopback.js';

const AUDIENCE = 'https://api.rogo.test';
const SCOPE = 'openid offline_access';

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

async function post(
  auth0: FakeAuth0,
  path: string,
  fields: Record<string, string>,
  json = false,
): Promise<Answer> {
  const res = await fetch(`${auth0.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function deviceCode(auth0: FakeAuth0, scope = SCOPE): Promise<Record<string, unknown>> {
  const answer = await post(auth0, '/oauth/device/code', {
    client_id: auth0.clientId,
    scope,
    audience: AUDIENCE,
  });
  expect(answer.status).toBe(200);
  return answer.body;
}

const poll = (auth0: FakeAuth0, code: unknown): Promise<Answer> =>
  post(auth0, '/oauth/token', {
    grant_type: DEVICE_CODE_GRANT,
    client_id: auth0.clientId,
    device_code: String(code),
  });

const refresh = (auth0: FakeAuth0, refreshToken: unknown): Promise<Answer> =>
  post(auth0, '/oauth/token', {
    grant_type: 'refresh_token',
    client_id: auth0.clientId,
    refresh_token: String(refreshToken),
  });

// A finished sign-in as `sub`: its token answer.
async function signIn(auth0: FakeAuth0, sub = 'auth0|person'): Promise<Record<string, unknown>> {
  const code = await deviceCode(auth0);
  auth0.approve(String(code['user_code']), sub);
  const answer = await poll(auth0, code['device_code']);
  expect(answer.status).toBe(200);
  return answer.body;
}

afterEach(() => {
  closeLoopbackServers();
});

describe('fake Auth0: the device flow', () => {
  it('answers pending until the person approves, then tokens once', async () => {
    const auth0 = startFakeAuth0({ accessTtlSec: 600, intervalSec: 5 });
    expect(auth0.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const code = await deviceCode(auth0);
    expect(code).toMatchObject({
      user_code: expect.stringMatching(/^[A-Z]{4}-[A-Z]{4}$/),
      verification_uri: expect.stringContaining('/activate'),
      expires_in: 900,
      interval: 5,
    });
    expect(String(code['verification_uri_complete'])).toContain(String(code['user_code']));
    expect(auth0.pendingUserCodes()).toEqual([code['user_code']]);

    const pending = await poll(auth0, code['device_code']);
    expect(pending).toEqual({
      status: 403,
      body: { error: 'authorization_pending', error_description: 'User has yet to authorize.' },
    });

    auth0.approve(String(code['user_code']), 'auth0|person');
    const tokens = await poll(auth0, code['device_code']);
    expect(tokens.status).toBe(200);
    expect(tokens.body).toMatchObject({
      access_token: expect.stringMatching(/^at_/),
      refresh_token: expect.stringMatching(/^rt_/),
      token_type: 'Bearer',
      expires_in: 600,
      scope: SCOPE,
    });
    expect(auth0.verify(String(tokens.body['access_token']))).toMatchObject({
      sub: 'auth0|person',
      audience: AUDIENCE,
      expired: false,
    });
    expect(auth0.pendingUserCodes()).toEqual([]);

    // A device code is spent by its first success.
    expect((await poll(auth0, code['device_code'])).body['error']).toBe('invalid_grant');
  });

  it('answers a denied code access_denied, and an expired one expired_token', async () => {
    const auth0 = startFakeAuth0({ deviceCodeTtlSec: 60 });
    const denied = await deviceCode(auth0);
    auth0.deny(String(denied['user_code']));
    expect((await poll(auth0, denied['device_code'])).body['error']).toBe('access_denied');

    const late = await deviceCode(auth0);
    auth0.advance(61_000);
    expect(auth0.pendingUserCodes()).toEqual([]);
    expect((await poll(auth0, late['device_code'])).body['error']).toBe('expired_token');
  });

  it('leaves out the refresh token without offline_access', async () => {
    const auth0 = startFakeAuth0();
    const code = await deviceCode(auth0, 'openid');
    auth0.approve(String(code['user_code']), 'auth0|person');
    const tokens = await poll(auth0, code['device_code']);
    expect(tokens.body['access_token']).toEqual(expect.any(String));
    expect(tokens.body).not.toHaveProperty('refresh_token');
  });

  it('refuses another client, and takes JSON bodies too', async () => {
    const auth0 = startFakeAuth0();
    const other = await post(auth0, '/oauth/device/code', { client_id: 'nope', scope: SCOPE });
    expect(other).toMatchObject({ status: 401, body: { error: 'unauthorized_client' } });

    const json = await post(
      auth0,
      '/oauth/device/code',
      { client_id: auth0.clientId, scope: SCOPE, audience: AUDIENCE },
      true,
    );
    expect(json.status).toBe(200);
    expect(json.body['device_code']).toEqual(expect.any(String));
  });
});

describe('fake Auth0: refresh', () => {
  it('rotates the refresh token, and a rotated-out one presented again revokes the family', async () => {
    const auth0 = startFakeAuth0({ rotation: true });
    const first = await signIn(auth0);

    const second = await refresh(auth0, first['refresh_token']);
    expect(second.status).toBe(200);
    expect(second.body['refresh_token']).toEqual(expect.any(String));
    expect(second.body['refresh_token']).not.toBe(first['refresh_token']);
    expect(second.body['access_token']).not.toBe(first['access_token']);

    // Repeated rotation: each answer's token is the next one to spend.
    const third = await refresh(auth0, second.body['refresh_token']);
    expect(third.status).toBe(200);
    expect(auth0.refreshTokenLive(String(third.body['refresh_token']))).toBe(true);

    // The stale token comes back (a refresh whose write never landed): reuse detection.
    const reused = await refresh(auth0, first['refresh_token']);
    expect(reused).toEqual({
      status: 403,
      body: { error: 'invalid_grant', error_description: 'Unknown or invalid refresh token.' },
    });
    // The whole family is gone, the newest token with it.
    expect(auth0.refreshTokenLive(String(third.body['refresh_token']))).toBe(false);
    expect((await refresh(auth0, third.body['refresh_token'])).body['error']).toBe('invalid_grant');
  });

  it('accepts a rotated-out token inside the reuse leeway, not after it', async () => {
    const auth0 = startFakeAuth0({ rotation: true, reuseLeewaySec: 30 });
    const first = await signIn(auth0);
    const second = await refresh(auth0, first['refresh_token']);
    expect(second.status).toBe(200);

    const within = await refresh(auth0, first['refresh_token']);
    expect(within.status).toBe(200);

    auth0.advance(31_000);
    expect((await refresh(auth0, first['refresh_token'])).body['error']).toBe('invalid_grant');
  });

  it('keeps one refresh token without rotation', async () => {
    const auth0 = startFakeAuth0({ rotation: false });
    const first = await signIn(auth0);
    const again = await refresh(auth0, first['refresh_token']);
    expect(again.status).toBe(200);
    expect(again.body).not.toHaveProperty('refresh_token');
    expect((await refresh(auth0, first['refresh_token'])).status).toBe(200);
  });

  it('expires access tokens on its clock', async () => {
    const auth0 = startFakeAuth0({ accessTtlSec: 60 });
    const tokens = await signIn(auth0);
    const access = String(tokens['access_token']);
    expect(auth0.verify(access)?.expired).toBe(false);
    auth0.advance(60_000);
    expect(auth0.verify(access)?.expired).toBe(true);
    expect(auth0.verify('at_unknown')).toBeNull();
  });

  it('answers scripted refusals once each, in order, then as usual', async () => {
    const auth0 = startFakeAuth0();
    const tokens = await signIn(auth0);
    auth0.refuseNext({ status: 429, error: 'too_many_requests' });
    auth0.refuseNext({ error: 'invalid_grant', description: 'revoked by the operator' });

    expect(await refresh(auth0, tokens['refresh_token'])).toMatchObject({
      status: 429,
      body: { error: 'too_many_requests' },
    });
    expect(await refresh(auth0, tokens['refresh_token'])).toEqual({
      status: 403,
      body: { error: 'invalid_grant', error_description: 'revoked by the operator' },
    });
    expect((await refresh(auth0, tokens['refresh_token'])).status).toBe(200);
    expect(
      auth0.calls
        .filter((call) => call.grant === 'refresh_token')
        .map((call) => call.error ?? call.status),
    ).toEqual(['too_many_requests', 'invalid_grant', 200]);
  });

  it('revokes the family a refresh token belongs to', async () => {
    const auth0 = startFakeAuth0();
    const tokens = await signIn(auth0);
    const revoked = await post(auth0, '/oauth/revoke', {
      client_id: auth0.clientId,
      token: String(tokens['refresh_token']),
    });
    expect(revoked.status).toBe(200);
    expect((await refresh(auth0, tokens['refresh_token'])).body['error']).toBe('invalid_grant');
  });
});

describe('the in-memory token store', () => {
  it('keeps one credential per api, copied in and out, and forgets it', async () => {
    const store = new InMemoryTokenStore();
    const api = 'https://mac03.tail1bf17.ts.net:4443';
    expect(await store.read(api)).toBeNull();

    const credential = { refreshToken: 'rt_one', savedAt: '2026-10-19T00:00:00.000Z' };
    await store.write(api, credential);
    credential.refreshToken = 'changed by the caller';
    const held = await store.read(api);
    expect(held).toEqual({ refreshToken: 'rt_one', savedAt: '2026-10-19T00:00:00.000Z' });
    if (held !== null) held.refreshToken = 'changed by a reader';
    expect((await store.read(api))?.refreshToken).toBe('rt_one');
    expect(await store.read('http://localhost:14500')).toBeNull();

    expect(await store.remove(api)).toBe(true);
    expect(await store.remove(api)).toBe(false);
    expect(await store.read(api)).toBeNull();
    expect(store.writes).toHaveLength(1);
  });

  it('holds what a sign-in and each rotation leave, so the stored token is always the live one', async () => {
    const auth0 = startFakeAuth0({ rotation: true });
    const store = new InMemoryTokenStore();
    const api = 'http://localhost:14500';

    const tokens = await signIn(auth0);
    await store.write(api, {
      refreshToken: String(tokens['refresh_token']),
      savedAt: new Date(auth0.now()).toISOString(),
    });
    for (let i = 0; i < 3; i += 1) {
      const held = await store.read(api);
      const answer = await refresh(auth0, held?.refreshToken);
      expect(answer.status).toBe(200);
      await store.write(api, {
        refreshToken: String(answer.body['refresh_token']),
        savedAt: new Date(auth0.now()).toISOString(),
      });
    }
    const live = await store.read(api);
    expect(auth0.refreshTokenLive(String(live?.refreshToken))).toBe(true);
    expect(store.writes).toHaveLength(4);
    expect(auth0.refreshTokenLive(store.writes[0]?.credential.refreshToken ?? '')).toBe(false);
  });
});
