// A fake Auth0 tenant on loopback for the editor bridge's specs
// (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1): the device-code flow and the token
// endpoint a Native application with the Device Code grant uses, with refresh-token rotation and
// reuse detection, so `rogo-mcp login` and its refresh run against something without a tenant.
//
//   POST /oauth/device/code   client_id, scope, audience → device_code, user_code, verification_uri…
//   POST /oauth/token         grant_type device_code (polled) or refresh_token
//   POST /oauth/revoke        client_id, token → the refresh token's family revoked
//
// Bodies are form-encoded or JSON, as Auth0 takes both. Errors are Auth0's `{ error,
// error_description }` with its statuses (403 for a pending or refused grant).
//
// Scriptable: a person approves or denies a user code (`approve`, `deny`); the clock moves
// (`advance`) so access tokens and device codes expire; the next token calls can be refused
// (`refuseNext`); rotation and the reuse leeway are options. Rotation's reuse detection is
// Auth0's: a rotated-out refresh token presented again after the leeway revokes its whole family,
// the newest token included. Access tokens are opaque; `verify` says whose, for which audience,
// and whether it has expired — what an in-process api in a spec checks a bearer against.

import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { onLoopback } from './loopback.js';

export const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export interface FakeAuth0Options {
  // The Native application's client id; any other is refused.
  clientId?: string;
  // Seconds an access token lives.
  accessTtlSec?: number;
  // Seconds a device code may be polled.
  deviceCodeTtlSec?: number;
  // The polling interval the device-code answer asks for.
  intervalSec?: number;
  // Rotate the refresh token on every refresh (Auth0's "Refresh Token Rotation").
  rotation?: boolean;
  // Seconds a rotated-out refresh token is still accepted (Auth0's "reuse interval").
  reuseLeewaySec?: number;
}

export interface FakeAuth0Call {
  path: string;
  grant: string | null;
  status: number;
  error: string | null;
}

export interface AccessTokenFacts {
  sub: string;
  audience: string | null;
  scope: string;
  expiresAt: number;
  expired: boolean;
}

export interface FakeAuth0 {
  // `http://127.0.0.1:<port>`; the bridge's profile names it as the Auth0 domain's URL.
  readonly url: string;
  readonly clientId: string;
  // Every request, in order.
  readonly calls: readonly FakeAuth0Call[];
  // The person at the verification page: approves the code as `sub`, or denies it.
  approve(userCode: string, sub: string): void;
  deny(userCode: string): void;
  // User codes issued and neither approved, denied nor expired.
  pendingUserCodes(): string[];
  // The next token calls answer this refusal, once each, in order.
  refuseNext(refusal: { status?: number; error: string; description?: string }): void;
  // Moves the fake's clock forward.
  advance(ms: number): void;
  now(): number;
  verify(accessToken: string): AccessTokenFacts | null;
  // Whether a refresh token would be accepted now.
  refreshTokenLive(refreshToken: string): boolean;
  close(): void;
}

interface DeviceCode {
  deviceCode: string;
  userCode: string;
  scope: string;
  audience: string | null;
  expiresAt: number;
  status: 'pending' | 'approved' | 'denied' | 'used';
  sub: string | null;
}

interface RefreshToken {
  family: string;
  sub: string;
  scope: string;
  audience: string | null;
  // When it was rotated out; null while it is the family's newest.
  rotatedAt: number | null;
}

interface Refusal {
  status: number;
  error: string;
  description: string;
}

class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    description: string,
  ) {
    super(description);
  }
}

const token = (prefix: string): string => `${prefix}_${randomBytes(18).toString('base64url')}`;

// Eight letters in two groups, as Auth0 shows them.
function userCodeOf(): string {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ';
  const bytes = randomBytes(8);
  const chars = [...bytes].map((byte) => letters[byte % letters.length] ?? 'B');
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

async function bodyOf(req: IncomingMessage): Promise<Map<string, string>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const type = req.headers['content-type'] ?? '';
  if (type.includes('application/json')) {
    const parsed = (raw === '' ? {} : JSON.parse(raw)) as Record<string, unknown>;
    return new Map(
      Object.entries(parsed).flatMap(([key, value]) =>
        typeof value === 'string' ? [[key, value] as const] : [],
      ),
    );
  }
  return new Map(new URLSearchParams(raw));
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function startFakeAuth0(options: FakeAuth0Options = {}): FakeAuth0 {
  const clientId = options.clientId ?? 'rogo-mcp-native';
  const accessTtlMs = (options.accessTtlSec ?? 3600) * 1000;
  const deviceTtlMs = (options.deviceCodeTtlSec ?? 900) * 1000;
  const intervalSec = options.intervalSec ?? 5;
  const rotation = options.rotation ?? true;
  const leewayMs = (options.reuseLeewaySec ?? 0) * 1000;

  let skew = 0;
  const now = (): number => Date.now() + skew;
  // A refresh token is accepted while it is the family's newest, or rotated out within the
  // leeway. With no leeway a rotated-out token is never accepted again, even in the millisecond
  // it was rotated in: a warm worker refreshes twice within one, and `> 0` would let it through.
  const withinLeeway = (held: RefreshToken): boolean =>
    held.rotatedAt === null || (leewayMs > 0 && now() - held.rotatedAt <= leewayMs);
  const calls: FakeAuth0Call[] = [];
  const refusals: Refusal[] = [];
  const deviceCodes = new Map<string, DeviceCode>();
  const byUserCode = new Map<string, DeviceCode>();
  const refreshTokens = new Map<string, RefreshToken>();
  const revokedFamilies = new Set<string>();
  const accessTokens = new Map<string, Omit<AccessTokenFacts, 'expired'>>();

  function issue(grant: {
    sub: string;
    scope: string;
    audience: string | null;
    family: string | null;
  }): Record<string, unknown> {
    const accessToken = token('at');
    accessTokens.set(accessToken, {
      sub: grant.sub,
      audience: grant.audience,
      scope: grant.scope,
      expiresAt: now() + accessTtlMs,
    });
    const body: Record<string, unknown> = {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(accessTtlMs / 1000),
      scope: grant.scope,
    };
    const offline = grant.scope.split(' ').includes('offline_access');
    if (offline && (grant.family === null || rotation)) {
      const refreshToken = token('rt');
      refreshTokens.set(refreshToken, {
        family: grant.family ?? randomUUID(),
        sub: grant.sub,
        scope: grant.scope,
        audience: grant.audience,
        rotatedAt: null,
      });
      body['refresh_token'] = refreshToken;
    }
    return body;
  }

  function requireClient(body: Map<string, string>): void {
    if (body.get('client_id') !== clientId) {
      throw new OAuthError(401, 'unauthorized_client', 'Unknown client.');
    }
  }

  function deviceCodeGrant(body: Map<string, string>): Record<string, unknown> {
    const code = deviceCodes.get(body.get('device_code') ?? '');
    if (code === undefined || code.status === 'used') {
      throw new OAuthError(403, 'invalid_grant', 'Invalid or expired device code.');
    }
    if (code.status === 'denied') throw new OAuthError(403, 'access_denied', 'User refused.');
    if (now() >= code.expiresAt) throw new OAuthError(403, 'expired_token', 'Device code expired.');
    if (code.status === 'pending') {
      throw new OAuthError(403, 'authorization_pending', 'User has yet to authorize.');
    }
    code.status = 'used';
    return issue({
      sub: code.sub ?? '',
      scope: code.scope,
      audience: code.audience,
      family: null,
    });
  }

  function refreshGrant(body: Map<string, string>): Record<string, unknown> {
    const presented = body.get('refresh_token') ?? '';
    const held = refreshTokens.get(presented);
    const invalid = new OAuthError(403, 'invalid_grant', 'Unknown or invalid refresh token.');
    if (held === undefined || revokedFamilies.has(held.family)) throw invalid;
    if (!withinLeeway(held)) {
      // Reuse detection: a rotated-out token came back, so the family is compromised.
      revokedFamilies.add(held.family);
      throw invalid;
    }
    if (rotation && held.rotatedAt === null) held.rotatedAt = now();
    // Without rotation the presented token stays the family's, and no new one is issued.
    return issue({
      sub: held.sub,
      scope: held.scope,
      audience: held.audience,
      family: held.family,
    });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const call: FakeAuth0Call = { path, grant: null, status: 200, error: null };
    calls.push(call);
    try {
      if (req.method !== 'POST') throw new OAuthError(404, 'not_found', `${path} is not served`);
      const body = await bodyOf(req);
      if (path === '/oauth/device/code') {
        requireClient(body);
        const code: DeviceCode = {
          deviceCode: token('dc'),
          userCode: userCodeOf(),
          scope: body.get('scope') ?? 'openid',
          audience: body.get('audience') ?? null,
          expiresAt: now() + deviceTtlMs,
          status: 'pending',
          sub: null,
        };
        deviceCodes.set(code.deviceCode, code);
        byUserCode.set(code.userCode, code);
        const url = new URL('/activate', `http://${req.headers.host ?? '127.0.0.1'}`);
        send(res, 200, {
          device_code: code.deviceCode,
          user_code: code.userCode,
          verification_uri: url.toString(),
          verification_uri_complete: `${url.toString()}?user_code=${code.userCode}`,
          expires_in: Math.floor(deviceTtlMs / 1000),
          interval: intervalSec,
        });
        return;
      }
      if (path === '/oauth/token') {
        call.grant = body.get('grant_type') ?? null;
        requireClient(body);
        const refusal = refusals.shift();
        if (refusal !== undefined) {
          throw new OAuthError(refusal.status, refusal.error, refusal.description);
        }
        if (call.grant === DEVICE_CODE_GRANT) {
          send(res, 200, deviceCodeGrant(body));
          return;
        }
        if (call.grant === 'refresh_token') {
          send(res, 200, refreshGrant(body));
          return;
        }
        throw new OAuthError(
          403,
          'unsupported_grant_type',
          `${call.grant ?? 'none'} is not served`,
        );
      }
      if (path === '/oauth/revoke') {
        requireClient(body);
        const held = refreshTokens.get(body.get('token') ?? '');
        if (held !== undefined) revokedFamilies.add(held.family);
        send(res, 200, {});
        return;
      }
      throw new OAuthError(404, 'not_found', `${path} is not served`);
    } catch (error) {
      if (!(error instanceof OAuthError)) throw error;
      call.status = error.status;
      call.error = error.error;
      send(res, error.status, { error: error.error, error_description: error.message });
    }
  }

  const server = onLoopback((req, res) => {
    handle(req, res).catch((error: unknown) => {
      send(res, 500, { error: 'server_error', error_description: String(error) });
    });
  });
  const { port } = server.address() as AddressInfo;

  function pendingCode(userCode: string): DeviceCode {
    const code = byUserCode.get(userCode);
    if (code?.status !== 'pending') {
      throw new Error(`fake-auth0: no pending user code ${userCode}`);
    }
    return code;
  }

  return {
    url: `http://127.0.0.1:${String(port)}`,
    clientId,
    calls,
    approve(userCode, sub) {
      const code = pendingCode(userCode);
      code.status = 'approved';
      code.sub = sub;
    },
    deny(userCode) {
      pendingCode(userCode).status = 'denied';
    },
    pendingUserCodes() {
      return [...byUserCode.values()]
        .filter((code) => code.status === 'pending' && now() < code.expiresAt)
        .map((code) => code.userCode);
    },
    refuseNext({ status = 403, error, description = 'Refused by the spec.' }) {
      refusals.push({ status, error, description });
    },
    advance(ms) {
      skew += ms;
    },
    now,
    verify(accessToken) {
      const facts = accessTokens.get(accessToken);
      return facts === undefined ? null : { ...facts, expired: now() >= facts.expiresAt };
    },
    refreshTokenLive(refreshToken) {
      const held = refreshTokens.get(refreshToken);
      if (held === undefined || revokedFamilies.has(held.family)) return false;
      return withinLeeway(held);
    },
    close() {
      server.close();
    },
  };
}
