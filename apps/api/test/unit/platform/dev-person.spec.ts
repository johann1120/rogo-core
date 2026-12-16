// A bypass stack's dev person (_plans/mvp-rework/12-authorize-by-permissions.md, A1, "Dev seams"):
// the web sends `bypass:<sub>` for the `rogo.devPerson` cookie on REST, SSR and the socket
// handshake — one value for all three — and the api takes the person from it. Plain `bypass`, a
// malformed sub and a machine subject stay the fixed dev person; `x-rogo-dev-system` still wins.

import express, { type Request, type Response } from 'express';
import type { Socket } from 'socket.io';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { env } from '../../../src/env.js';
import { authBypassMiddleware } from '../../../src/platform/features/middleware/authBypass.js';
import { devPersonOfToken } from '../../../src/shared/core/domain/dev-person.js';
import {
  type SocketData,
  socketAuthMiddleware,
} from '../../../src/shared/infrastructure/events/realtime/socketAuthMiddleware.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

afterEach(() => {
  closeLoopbackServers();
});

function subjectOf(headers: Record<string, string>) {
  const app = express();
  app.use(authBypassMiddleware);
  app.get('/', (req: Request, res: Response) => {
    res.json((req as unknown as { auth: unknown }).auth);
  });
  return request(onLoopback(app)).get('/').set(headers);
}

describe('devPersonOfToken', () => {
  it('reads the person of `bypass:<sub>`', () => {
    expect(devPersonOfToken('bypass:dev-eng')).toBe('dev-eng');
    expect(devPersonOfToken('bypass:auth0|abc123')).toBe('auth0|abc123');
    expect(devPersonOfToken('bypass:ada@example.com')).toBe('ada@example.com');
  });

  it('names nobody for plain bypass, a malformed sub or a machine subject', () => {
    expect(devPersonOfToken('bypass')).toBeNull();
    expect(devPersonOfToken('bypass:')).toBeNull();
    expect(devPersonOfToken('bypass:has space')).toBeNull();
    expect(devPersonOfToken(`bypass:${'x'.repeat(101)}`)).toBeNull();
    expect(devPersonOfToken('bypass:retro-bot@clients')).toBeNull();
    expect(devPersonOfToken('eyJhbGciOi.jwt.token')).toBeNull();
    expect(devPersonOfToken()).toBeNull();
  });
});

describe('authBypassMiddleware — the dev person on REST and SSR', () => {
  it('makes the request the person `Bearer bypass:<sub>` names', async () => {
    const res = await subjectOf({ authorization: 'Bearer bypass:dev-viewer' });
    expect(res.body).toEqual({ sub: 'dev-viewer' });
  });

  it('keeps the fixed dev person for plain bypass and no header', async () => {
    expect((await subjectOf({ authorization: 'Bearer bypass' })).body).toEqual({
      sub: 'dev-bypass-user',
    });
    expect((await subjectOf({})).body).toEqual({ sub: 'dev-bypass-user' });
  });

  it('never makes a machine subject a person through it', async () => {
    const res = await subjectOf({ authorization: 'Bearer bypass:retro-bot@clients' });
    expect(res.body).toEqual({ sub: 'dev-bypass-user' });
  });

  it('lets x-rogo-dev-system win over a dev person', async () => {
    const res = await subjectOf({
      authorization: 'Bearer bypass:dev-viewer',
      'x-rogo-dev-system': 'retro-bot',
    });
    expect(res.body).toEqual({ sub: 'retro-bot@clients' });
  });
});

function handshake(auth: { token?: string }, authorization?: string): Promise<SocketData> {
  const socket = {
    data: {},
    handshake: { auth, headers: authorization === undefined ? {} : { authorization } },
  } as unknown as Socket;
  const verifier = () => Promise.reject(new Error('no verifier under bypass'));
  return new Promise((resolve, reject) => {
    socketAuthMiddleware(verifier)(socket, (error) => {
      if (error === undefined) resolve(socket.data as SocketData);
      else reject(error);
    });
  });
}

describe('socketAuthMiddleware — the dev person on the socket handshake', () => {
  const bypass = env.AUTH_BYPASS;

  afterEach(() => {
    (env as { AUTH_BYPASS: boolean }).AUTH_BYPASS = bypass;
  });

  it('attaches the person the bypass token names, from `auth` or the header', async () => {
    (env as { AUTH_BYPASS: boolean }).AUTH_BYPASS = true;
    expect((await handshake({ token: 'bypass:dev-eng' })).user).toEqual({ sub: 'dev-eng' });
    expect((await handshake({}, 'Bearer bypass:dev-req')).user).toEqual({ sub: 'dev-req' });
  });

  it('attaches the fixed dev person for plain bypass', async () => {
    (env as { AUTH_BYPASS: boolean }).AUTH_BYPASS = true;
    expect((await handshake({ token: 'bypass' })).user?.sub).toBe('dev-bypass-user');
    expect((await handshake({})).user?.sub).toBe('dev-bypass-user');
  });

  it('reads no dev person without AUTH_BYPASS: the token goes to the verifier', async () => {
    (env as { AUTH_BYPASS: boolean }).AUTH_BYPASS = false;
    await expect(handshake({ token: 'bypass:dev-eng' })).rejects.toThrow('unauthorized');
  });
});
